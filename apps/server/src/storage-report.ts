// What takes the space, by kind of data and by app. SQLite does not say how many bytes each table has without reading all of it,
// so this counts the rows, weighs some of them and shares out what the file has. It runs in a query worker.
import type { DB } from "./db.ts";
import { pageBytes } from "./db.ts";
import type { TelemetryReads } from "./telemetry-reads.ts";

export const STORAGE_KINDS = [
  "events",
  "sessions",
  "performance",
  "errors",
  "feedback",
  "people",
  "revenue",
  "debug_files",
  "monitors",
  "other",
  "spans",
  "logs",
] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];

const KIND_OF: Record<string, StorageKind> = {
  events: "events",
  sessions: "sessions",
  perf: "performance",
  errors: "errors",
  issues: "errors",
  symbolications: "errors",
  feedback: "feedback",
  survey_responses: "feedback",
  users: "people",
  identities: "people",
  rc_aliases: "people",
  revenue_events: "revenue",
  debug_files: "debug_files",
  source_maps: "debug_files",
  monitor_results: "monitors",
  monitor_history: "monitors",
  service_incidents: "monitors",
};
/** Rows of each table and app that are weighed. */
const SAMPLE = 1_000;
/** What SQLite adds to each row, in its table and in each index. */
const PER_ROW = 12;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The rows of a table by app, and about how many bytes they take with their indexes. */
const weigh = (db: DB, table: string): { appId: string | null; rows: number; bytes: number }[] => {
  const name = quoted(table);
  const columns = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);
  const indexes = (db.prepare(`PRAGMA index_list(${name})`).all() as { name: string; partial: number }[]).filter(
    (i) => !i.partial,
  );
  const times = new Map(columns.map((c) => [c, 1]));
  for (const index of indexes)
    for (const { name: column } of db.prepare(`PRAGMA index_info(${quoted(index.name)})`).all() as { name: string | null }[])
      if (column !== null) times.set(column, (times.get(column) ?? 0) + 1);
  // octet_length reads the header of a row, and not the large values that are in other pages.
  const size = [...times].map(([c, n]) => `COALESCE(octet_length(${quoted(c)}), 0) * ${n}`).join(" + ");
  const perRow = PER_ROW * (1 + indexes.length);
  const byApp = columns.includes("app_id");
  const counts = (
    byApp
      ? db.prepare(`SELECT app_id appId, COUNT(*) n FROM ${name} GROUP BY app_id`)
      : db.prepare(`SELECT NULL appId, COUNT(*) n FROM ${name}`)
  ).all() as { appId: string | null; n: number }[];
  const mean = db.prepare(
    `SELECT COALESCE(AVG(size), 0) size FROM (SELECT ${size} size FROM ${name} ${byApp ? "WHERE app_id IS ?" : "WHERE ? IS NULL"} LIMIT ${SAMPLE})`,
  );
  return counts
    .filter(({ n }) => n > 0)
    .map(({ appId, n }) => ({ appId, rows: n, bytes: n * ((mean.get(appId) as { size: number }).size + perRow) }));
};

export interface StorageShare {
  readonly kind: StorageKind;
  readonly bytes: number;
  readonly rows: number;
  /** Null for what is of no app. */
  readonly apps: { readonly id: string | null; readonly name: string | null; readonly bytes: number; readonly rows: number }[];
}

export const createStorageReport = (db: DB, telemetry: TelemetryReads, now: () => number) => () => {
  const names = new Map(
    (db.prepare("SELECT id, name FROM apps").all() as { id: string; name: string }[]).map((a) => [a.id, a.name]),
  );
  const share = (weights: { kind: StorageKind; appId: string | null; rows: number; bytes: number }[], usedBytes: number) => {
    const total = weights.reduce((sum, w) => sum + w.bytes, 0);
    const kinds = new Map<StorageKind, Map<string | null, { bytes: number; rows: number }>>();
    for (const { kind, appId, rows, bytes } of weights) {
      const apps = kinds.get(kind) ?? new Map<string | null, { bytes: number; rows: number }>();
      kinds.set(kind, apps);
      // One of an app that is no longer there is of nobody.
      const id = appId !== null && names.has(appId) ? appId : null;
      const before = apps.get(id) ?? { bytes: 0, rows: 0 };
      apps.set(id, { bytes: before.bytes + (bytes / total) * usedBytes, rows: before.rows + rows });
    }
    return [...kinds].map(([kind, found]): StorageShare => {
      const apps = [...found]
        .map(([id, a]) => ({ id, name: id === null ? null : names.get(id)!, bytes: Math.round(a.bytes), rows: a.rows }))
        .toSorted((a, b) => b.bytes - a.bytes);
      return { kind, bytes: apps.reduce((sum, a) => sum + a.bytes, 0), rows: apps.reduce((sum, a) => sum + a.rows, 0), apps };
    });
  };

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as {
    name: string;
  }[];
  const kinds = share(
    tables.flatMap(({ name }) => weigh(db, name).map((w) => ({ kind: KIND_OF[name] ?? ("other" as const), ...w }))),
    pageBytes(db).used,
  );
  // Each source counts what it has as it comes, so here nothing has to be weighed.
  const ofBackends = telemetry.read(
    ({ db: file }) =>
      share(
        file
          .prepare(
            `SELECT 'spans' kind, app_id appId, SUM(spans) rows, SUM(bytes) bytes FROM backend_sources GROUP BY app_id
             UNION ALL SELECT 'logs', app_id, SUM(logs), SUM(bytes) FROM backend_log_sources GROUP BY app_id`,
          )
          .all()
          .map((w) => w as { kind: StorageKind; appId: string; rows: number; bytes: number })
          .filter((w) => w.bytes > 0),
        pageBytes(file).used,
      ),
    () => null,
  );
  const byBytes = (a: StorageShare, b: StorageShare) => b.bytes - a.bytes;
  return {
    computedAt: now(),
    database: kinds.toSorted(byBytes),
    /** Null when its file cannot be read. */
    telemetry: ofBackends?.toSorted(byBytes) ?? null,
  };
};
