// Moves the spans and the logs that an earlier version kept in the main database to the file of the telemetry.
//
// It runs in the background, in the thread that writes the telemetry. The newest go first: they are what people look for, and
// what comes meanwhile gets higher ids, which is the order in which everything expires. Each part is on the disk in the new file
// before it leaves the old one, and a part that is copied again finds itself there, so it can stop at any moment.
import { groupBytes, logBytes } from "./backend-logs.ts";
import { spanBytes } from "./backend-traces.ts";
import { type DB, tx } from "./db.ts";
import { TELEMETRY_USED } from "./erasure-tables.ts";

/** Rows of each part. The main database is locked while one is deleted there. */
const PART = 500;
/** Milliseconds between two parts, so that the apps find the main database free. */
const REST = 5;
/** And until it looks again when the disk has no room. */
const WAIT = 5_000;

type Id = { id: number };
type Row = Record<string, string | number | Uint8Array | null>;
const hasTable = (db: DB, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
/** The first tables that an earlier version made, and the last ones that the move deletes. */
export const hasOldTelemetry = (main: DB) => hasTable(main, "backend_sources") || hasTable(main, "backend_log_sources");

/** Yields the milliseconds to rest. `main` has to be able to write. */
export const moveTelemetry = function* (main: DB, db: DB, hasRoom: () => boolean): Generator<number, void> {
  const read = (table: string) => (hasTable(main, table) ? (main.prepare(`SELECT * FROM ${table}`).all() as Row[]) : []);
  const last = (table: string) => (db.prepare(`SELECT COALESCE(MAX(id), 0) id FROM ${table}`).get() as Id).id;
  // Whoever erases a person has to know that there is something here (erasures.ts).
  main.prepare("INSERT OR IGNORE INTO server_state (key, value) VALUES (?, '1')").run(TELEMETRY_USED);
  // A power cut must not take from the new file what the old one no longer has.
  db.exec("PRAGMA synchronous = FULL");

  /** The ids that rows of the old tables have here. */
  const [sources, operations, logSources, groups] = Array.from({ length: 4 }, () => new Map<number, number>());
  /** What is added to the ids, when this file already had something: somebody went back to an earlier version for a while. */
  const offsets = tx(db, () => {
    const before = db.prepare("SELECT value FROM telemetry_state WHERE key = 'move'").get() as { value: string } | undefined;
    const from = before
      ? (JSON.parse(before.value) as { spans: number; logs: number })
      : { spans: last("backend_spans"), logs: last("backend_logs") };
    db.prepare("INSERT OR REPLACE INTO telemetry_state (key, value) VALUES ('move', ?)").run(JSON.stringify(from));

    for (const [table, into] of [
      ["backend_sources", sources!],
      ["backend_log_sources", logSources!],
    ] as const) {
      const add = db.prepare(
        `INSERT INTO ${table} (app_id, environment, service, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET first_seen = MIN(first_seen, excluded.first_seen), last_seen = MAX(last_seen, excluded.last_seen)
         RETURNING id`,
      );
      for (const s of read(table))
        into.set(Number(s.id), (add.get(s.app_id!, s.environment!, s.service!, s.first_seen!, s.last_seen!) as Id).id);
    }
    const addOperation = db.prepare(
      `INSERT INTO backend_operations (source_id, kind, name, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET last_seen = MAX(last_seen, excluded.last_seen) RETURNING id`,
    );
    for (const o of read("backend_operations"))
      operations!.set(
        Number(o.id),
        (addOperation.get(sources!.get(Number(o.source_id))!, o.kind!, o.name!, o.last_seen!) as Id).id,
      );
    const group = db.prepare(
      "SELECT id FROM backend_log_groups WHERE source_id = ? AND text = ? AND logger = ? AND event = ? AND error_type = ?",
    );
    const addGroup = db.prepare(
      "INSERT INTO backend_log_groups (source_id, text, logger, event, error_type, last_seen) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    );
    const grow = db.prepare("UPDATE backend_log_sources SET bytes = bytes + ? WHERE id = ?");
    for (const g of read("backend_log_groups")) {
      const source = logSources!.get(Number(g.source_id))!;
      const key = [source, g.text!, g.logger!, g.event!, g.error_type!] as const;
      const found = group.get(...key) as Id | undefined;
      if (!found) grow.run(groupBytes(key.slice(1).join("")), source);
      groups!.set(Number(g.id), (found ?? (addGroup.get(...key, g.last_seen!) as Id)).id);
    }
    const addRequest = db.prepare(
      "INSERT OR IGNORE INTO backend_log_requests (credential_id, hash, done, at) VALUES (?, ?, ?, ?)",
    );
    for (const r of read("backend_log_requests")) addRequest.run(r.credential_id!, r.hash!, r.done!, r.at!);
    const addErased = db.prepare("INSERT OR IGNORE INTO backend_log_erased (app_id, trace_hash, at) VALUES (?, ?, ?)");
    for (const e of read("backend_log_erased")) addErased.run(e.app_id!, e.trace_hash!, e.at!);
    return from;
  });

  const parts = (
    table: "backend_spans" | "backend_logs",
    {
      columns,
      same,
      offset,
      place,
      bytes,
    }: {
      /** All but the id. */
      columns: readonly string[];
      /** Those that say whether a row with that id is this one. */
      same: readonly string[];
      offset: number;
      /** Gives the row its ids of this file, or answers null when its app is no longer there. */
      place: (row: Row) => number | null;
      bytes: (row: Row) => number;
    },
  ) => {
    if (!hasTable(main, table)) return () => false;
    const newest = main.prepare(`SELECT * FROM ${table} ORDER BY id DESC LIMIT ${PART}`);
    const forget = main.prepare(`DELETE FROM ${table} WHERE id >= ?`);
    const add = db.prepare(
      `INSERT INTO ${table} (id, ${columns.join(", ")}) VALUES (?, ${columns.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING`,
    );
    const taken = db.prepare(`SELECT (${same.map((c) => `${c} IS ?`).join(" AND ")}) same FROM ${table} WHERE id = ?`);
    const grow = db.prepare(
      `UPDATE ${table === "backend_spans" ? "backend_sources SET spans = spans" : "backend_log_sources SET logs = logs"} + 1, bytes = bytes + ? WHERE id = ?`,
    );
    return () => {
      const rows = newest.all() as Row[];
      if (rows.length === 0) return false;
      tx(db, () => {
        // From the oldest on, so that the ones that need another id keep their order.
        for (const row of rows.toReversed()) {
          const source = place(row);
          if (source === null) continue;
          const values = columns.map((c) => row[c]!);
          const id = Number(row.id) + offset;
          let { changes } = add.run(id, ...values);
          const other = Number(changes) === 0 && (taken.get(...same.map((c) => row[c]!), id) as { same: number } | undefined);
          if (other && other.same === 0) ({ changes } = add.run(null, ...values));
          if (Number(changes) > 0) grow.run(bytes(row), source);
        }
      });
      forget.run(rows.at(-1)!.id!);
      return true;
    };
  };
  const spans = parts("backend_spans", {
    columns:
      "source_id operation_id trace_id span_id parent_id start_us duration_us error entry weight version attributes received_at".split(
        " ",
      ),
    same: ["trace_id", "span_id"],
    offset: offsets.spans,
    place: (row) => {
      const [source, operation] = [sources!.get(Number(row.source_id)), operations!.get(Number(row.operation_id))];
      if (source === undefined || operation === undefined) return null;
      [row.source_id, row.operation_id] = [source, operation];
      return source;
    },
    bytes: (row) => spanBytes(row.attributes as string | null, row.version as string | null),
  });
  const logs = parts("backend_logs", {
    columns: "source_id group_id time_us time_from severity trace_id span_id version text received_at".split(" "),
    same: ["source_id", "group_id", "time_us", "received_at"],
    offset: offsets.logs,
    place: (row) => {
      const [source, group] = [logSources!.get(Number(row.source_id)), groups!.get(Number(row.group_id))];
      if (source === undefined || group === undefined) return null;
      [row.source_id, row.group_id] = [source, group];
      return source;
    },
    bytes: (row) => logBytes(row.text as string | null, row.version as string | null),
  });

  // The newest of both before anything else is stored, so that what comes from now on is newer.
  for (let [more, moreLogs] = [spans(), logs()]; more || moreLogs;) {
    yield REST;
    while (!hasRoom()) yield WAIT;
    if (more) more = spans();
    if (moreLogs) moreLogs = logs();
  }
  // The names go last, and at once: without them the next start could not go on.
  tx(main, () => {
    for (const table of ["spans", "operations", "sources", "logs", "log_groups", "log_requests", "log_erased", "log_sources"])
      main.exec(`DROP TABLE IF EXISTS backend_${table}`);
  });
  db.prepare("DELETE FROM telemetry_state WHERE key = 'move'").run();
  db.exec("PRAGMA synchronous = NORMAL");
};

/** About how many are left to move. */
export const leftToMove = (main: DB) =>
  ["backend_spans", "backend_logs"].reduce(
    (sum, table) =>
      sum +
      (hasTable(main, table)
        ? (
            main.prepare(`SELECT COALESCE((SELECT MAX(id) FROM ${table}) - (SELECT MIN(id) FROM ${table}) + 1, 0) n`).get() as {
              n: number;
            }
          ).n
        : 0),
    0,
  );
