// Stores the logs that backends send, in the thread that writes the telemetry (telemetry-work.ts). What came and what did not is
// in backend-log-status.ts, reading them in backend-log-report.ts, and what ties them to a person in backend-log-links.ts.
import type { BackendCredentials, Sender } from "./backend-credentials.ts";
import { add, type Came, type Counts, createStorage, sourceOf } from "./backend-intake.ts";
import type { LogConfig } from "./backend-limits.ts";
import { type Level, levelOf, firstOf, LOG_LIMITS } from "./backend-log-levels.ts";
import type { LogRejection } from "./backend-log-schemas.ts";
import { traceHash } from "./backend-log-links.ts";
import { cleanLogText } from "./backend-log-text.ts";
import { cleanErrorType, cleanName } from "./backend-span-fields.ts";
import { BACKEND_LIMITS } from "./backend-trace-schemas.ts";
import { type DB, tx } from "./db.ts";
import { type LogRecord, type LogsRequest } from "./otlp-logs.ts";
import { DAY } from "./util.ts";

/** Logs in one transaction. The server answers others between two of them. */
const CHUNK = 100;
const SWEEP_CHUNK = 1_000;
/** What a log and a group take with their indexes, besides their texts. Measured: see docs/backend-logs.md. */
const LOG_BYTES = 125;
const GROUP_BYTES = 60;
export const logBytes = (text: string | null, version: string | null) =>
  LOG_BYTES + Buffer.byteLength(text ?? "") + (version?.length ?? 0);
/** Once in the table and once in its index. */
export const groupBytes = (texts: string) => GROUP_BYTES + 2 * Buffer.byteLength(texts);
const OTHER_MESSAGES = "(other messages)";

export type StoredLogs = Came<LogRejection>;
type Group = Record<"text" | "logger" | "event" | "errorType", string>;

const NAMES: Record<string, Level> = {
  trace: "trace",
  verbose: "trace",
  debug: "debug",
  info: "info",
  information: "info",
  notice: "info",
  log: "info",
  warn: "warn",
  warning: "warn",
  err: "error",
  error: "error",
  severe: "error",
  crit: "fatal",
  critical: "fatal",
  fatal: "fatal",
  alert: "fatal",
  emerg: "fatal",
  emergency: "fatal",
  panic: "fatal",
};
/** The number, or the one of its name, or `error` when it has one. Null when nothing says it. */
const severityOf = ({ severity, severityText, attributes }: LogRecord): number | null => {
  if (severity > 0) return severity;
  const level = severityText.trim().toLowerCase();
  if (Object.hasOwn(NAMES, level)) return firstOf(NAMES[level]!);
  return attributes.has("exception.type") ? firstOf("error") : null;
};

/** The packages of npm begin with `@`, which would look like an address. */
const loggerOf = (name: string) => (/^@[\w.-]+\/[\w./-]+$/.test(name) ? `@${cleanName(name.slice(1))}` : cleanName(name));

/** Its own time, or when it was observed, or now. One from the future is a wrong clock, and says nothing. */
const timeOf = ({ timeUs, observedUs }: LogRecord, newest: number, nowUs: number) =>
  timeUs !== null && timeUs <= newest
    ? { us: timeUs, from: 0 }
    : observedUs !== null && observedUs <= newest
      ? { us: observedUs, from: 1 }
      : { us: nowUs, from: 2 };

/** `db` is the file of the telemetry. The credentials are read from the main database before each part is stored. */
export const createLogStore = (
  db: DB,
  { config, credentials, now }: { config: LogConfig; credentials: BackendCredentials; now: () => number },
) => {
  const storageOf = createStorage(db, {
    table: "backend_log_sources",
    credentials,
    signal: "logs",
    maxBytes: config.megabytes * 1_000_000,
  });
  const q = {
    source: db.prepare("SELECT id FROM backend_log_sources WHERE app_id = ? AND environment = ? AND service = ?"),
    sources: db.prepare("SELECT COUNT(*) n FROM backend_log_sources WHERE app_id = ?"),
    addSource: db.prepare(
      "INSERT INTO backend_log_sources (app_id, environment, service, first_seen, last_seen) VALUES (?, ?, ?, ?4, ?4) RETURNING id",
    ),
    grow: db.prepare(
      "UPDATE backend_log_sources SET logs = logs + ?, bytes = bytes + ?, last_seen = MAX(last_seen, ?) WHERE id = ?",
    ),
    group: db.prepare(
      `UPDATE backend_log_groups SET last_seen = MAX(last_seen, ?)
       WHERE source_id = ? AND text = ? AND logger = ? AND event = ? AND error_type = ? RETURNING id`,
    ),
    groups: db.prepare("SELECT COUNT(*) n FROM backend_log_groups WHERE source_id = ?"),
    addGroup: db.prepare(
      `INSERT INTO backend_log_groups (last_seen, source_id, text, logger, event, error_type) VALUES (?, ?, ?, ?, ?, ?)
       RETURNING id`,
    ),
    log: db.prepare(
      `INSERT INTO backend_logs (source_id, group_id, time_us, time_from, severity, trace_id, span_id, version, text, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    request: db.prepare("SELECT done FROM backend_log_requests WHERE credential_id = ? AND hash = ? AND at > ?"),
    saveRequest: db.prepare(
      `INSERT INTO backend_log_requests (credential_id, hash, done, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (credential_id, hash) DO UPDATE SET done = excluded.done, at = excluded.at`,
    ),
    anyErased: db.prepare("SELECT 1 FROM backend_log_erased WHERE app_id = ? LIMIT 1"),
    erased: db.prepare("SELECT 1 FROM backend_log_erased WHERE app_id = ? AND trace_hash = ?"),
  };

  /**
   * Stores a request that was read, and pauses often. `hash` is the one of its bytes: the same one within an hour goes on
   * after the last log that is stored. `redacted` are the extra names that the app chose to redact. With `errorsOnly` the disk
   * has no place for the rest. Answers null when the credential was revoked, or lost its logs, meanwhile.
   */
  const store = function* (
    sender: Sender,
    request: LogsRequest,
    { hash, redacted, errorsOnly }: { hash: Uint8Array; redacted: readonly string[]; errorsOnly: boolean },
  ): Generator<void, StoredLogs | null> {
    const at = now();
    const [oldest, newest] = [(at - config.days * DAY) * 1_000, (at + BACKEND_LIMITS.aheadMs) * 1_000];
    const { share } = storageOf(sender.app_id);
    const keep = sender.log_text;
    const least = firstOf(sender.log_level);
    const hidden = redacted.map((key) => key.toLowerCase());
    /** A field whose name has one of those keys is dropped, like the attributes of a span. */
    const shown = (field: string) => !hidden.some((key) => field.includes(key));
    const [withLogger, withEvent, withError] = [shown("logger"), shown("event.name"), shown("error.type")];
    const checkErased = q.anyErased.get(sender.app_id) !== undefined;

    // Without any time, two requests with the same bytes may well be two different ones.
    const known = request.groups.some((g) => g.records.some((r) => r.timeUs !== null || r.observedUs !== null));
    const before = known
      ? (q.request.get(sender.id, hash, at - LOG_LIMITS.repeatMs) as { done: number } | undefined)?.done
      : undefined;
    const done = before ?? 0;

    const [rejected, filtered]: [Counts<LogRejection>, Counts<string>] = [{}, {}];
    if (before === undefined) add(rejected, "too_many_logs", request.omitted);
    const sources = new Map<string, number | null>();
    const groups = new Map<string, number>();
    const counts = new Map<number, number>();
    const sourceId = (service: string) => {
      const found = sources.get(service);
      if (found !== undefined) return found;
      const row = (q.source.get(sender.app_id, sender.environment, service) ??
        ((q.sources.get(sender.app_id) as { n: number }).n < LOG_LIMITS.sourcesPerApp
          ? q.addSource.get(sender.app_id, sender.environment, service, at)
          : undefined)) as { id: number } | undefined;
      sources.set(service, row?.id ?? null);
      return row?.id ?? null;
    };
    /** The group of a log, and the bytes that it takes when it is new. */
    const groupId = (source: number, group: Group, isError: boolean): { id: number; bytes: number } => {
      const { text, logger, event, errorType } = group;
      const key = JSON.stringify([source, text, logger, event, errorType]);
      const found = groups.get(key);
      if (found !== undefined) return { id: found, bytes: 0 };
      let id = (q.group.get(at, source, text, logger, event, errorType) as { id: number } | undefined)?.id;
      let bytes = 0;
      if (id === undefined) {
        const count = counts.get(source) ?? (q.groups.get(source) as { n: number }).n;
        counts.set(source, count);
        // A service that writes a different text each time must not leave its errors without a place.
        const most = isError ? LOG_LIMITS.groupsPerSource : LOG_LIMITS.groupsPerSource / 2;
        if (count >= most && text !== OTHER_MESSAGES)
          return groupId(source, { text: OTHER_MESSAGES, logger: "", event: "", errorType: "" }, isError);
        id = (q.addGroup.get(at, source, text, logger, event, errorType) as { id: number }).id;
        counts.set(source, count + 1);
        bytes = groupBytes(text + logger + event + errorType);
      }
      groups.set(key, id);
      return { id, bytes };
    };

    type Ready = { log: LogRecord; severity: number; us: number; from: number };
    const insert = (source: number, version: string | null, { log, severity, us, from }: Ready) => {
      const attribute = (key: string) => log.attributes.get(key);
      // OpenTelemetry records an exception by itself without a body, and its message is the text then.
      const raw = keep === "none" ? null : (log.body ?? attribute("exception.message") ?? null);
      const { template, message } =
        raw === null ? { template: null, message: null } : cleanLogText(String(raw), keep === "message", hidden);
      const errorType = attribute("exception.type") ?? attribute("error.type");
      const group = groupId(
        source,
        {
          text: template ?? "",
          logger: withLogger ? loggerOf(log.scope.name) : "",
          event: withEvent ? cleanName(log.event || String(attribute("event.name") ?? "")) : "",
          errorType: withError && errorType !== undefined ? cleanErrorType(errorType) : "",
        },
        severity >= firstOf("error"),
      );
      const erased = checkErased && log.traceId !== null && q.erased.get(sender.app_id, traceHash(log.traceId)) !== undefined;
      const text = erased || message === template ? null : message;
      const [traceId, spanId] = erased ? [null, null] : [log.traceId, log.spanId];
      q.log.run(source, group.id, us, from, severity, traceId, spanId, version, text, at);
      return logBytes(text, version) + group.bytes;
    };

    let [accepted, repeated, index] = [0, 0, 0];
    for (const group of request.groups) {
      const to = sourceOf(sender, group.resource);
      for (let start = 0; start < group.records.length; start += CHUNK) {
        const ready: Ready[] = [];
        for (const log of group.records.slice(start, start + CHUNK)) {
          const again = index++ < done;
          const severity = severityOf(log);
          const time = timeOf(log, newest, at * 1_000);
          const isError = (severity ?? 0) >= firstOf("error");
          if (again) {
            // Only what could be stored then. The rest was counted for what it was.
            if (typeof to !== "string" && (severity ?? firstOf("info")) >= least && time.us >= oldest) repeated++;
          } else if (typeof to === "string") add(rejected, to);
          // The specification lets a receiver take one without a level as `info`.
          else if ((severity ?? firstOf("info")) < least) add(filtered, severity === null ? "unspecified" : levelOf(severity));
          else if (time.us < oldest) add(rejected, "too_old");
          else if (errorsOnly && !isError) add(rejected, "disk_full");
          else if (share >= (isError ? 1 : LOG_LIMITS.errorsOnlyFrom)) add(rejected, "storage_full");
          else ready.push({ log, severity: severity ?? firstOf("info"), ...time });
        }
        if (ready.length > 0 && typeof to !== "string") {
          const went = tx(db, () => {
            if (!credentials.allows(sender, "logs")) return false;
            const source = sourceId(to.service);
            if (source === null) add(rejected, "too_many_services", ready.length);
            else {
              const bytes = ready.reduce((sum, log) => sum + insert(source, to.version, log), 0);
              q.grow.run(ready.length, bytes, at, source);
              accepted += ready.length;
            }
            if (known) q.saveRequest.run(sender.id, hash, index, at);
            return true;
          });
          if (!went) return null;
        }
        yield;
      }
    }
    // What was left out must not count again either.
    if (known && before === undefined && index > 0)
      tx(db, () => {
        if (credentials.allows(sender, "logs")) q.saveRequest.run(sender.id, hash, index, at);
      });
    return { accepted: accepted + repeated, repeated, rejected, filtered };
  };

  /** Deletes what is older than the server keeps, a little at a time. */
  const sweep = function* (): Generator<void, number> {
    const cutoff = now() - config.days * DAY;
    const oldest = db.prepare(
      `DELETE FROM backend_logs WHERE received_at < ? AND id IN (SELECT id FROM backend_logs ORDER BY id LIMIT ${SWEEP_CHUNK})
       RETURNING source_id, COALESCE(length(CAST(text AS BLOB)), 0) + COALESCE(length(version), 0) size`,
    );
    const oldGroups = db.prepare(
      `DELETE FROM backend_log_groups WHERE id IN (SELECT id FROM backend_log_groups WHERE last_seen < ? LIMIT ${SWEEP_CHUNK})
       RETURNING source_id, 2 * length(CAST(text || logger || event || error_type AS BLOB)) size`,
    );
    let total = 0;
    for (const [statement, each] of [
      [oldest, LOG_BYTES],
      [oldGroups, GROUP_BYTES],
    ] as const)
      for (;;) {
        const deleted = tx(db, () => {
          const rows = statement.all(cutoff) as { source_id: number; size: number }[];
          const bySource = new Map<number, { logs: number; bytes: number }>();
          for (const { source_id, size } of rows) {
            const s = bySource.get(source_id) ?? { logs: 0, bytes: 0 };
            bySource.set(source_id, { logs: s.logs + (statement === oldest ? 1 : 0), bytes: s.bytes + size + each });
          }
          for (const [id, s] of bySource) q.grow.run(-s.logs, -s.bytes, 0, id);
          return rows.length;
        });
        if (statement === oldest) total += deleted;
        yield;
        if (deleted < SWEEP_CHUNK) break;
      }
    tx(db, () => {
      db.prepare("DELETE FROM backend_log_sources WHERE last_seen < ? AND logs <= 0").run(cutoff);
      db.prepare("DELETE FROM backend_log_requests WHERE at < ?").run(now() - LOG_LIMITS.repeatMs);
      db.prepare("DELETE FROM backend_log_erased WHERE at < ?").run(cutoff);
    });
    return total;
  };

  return { store, sweep };
};
export type LogStore = ReturnType<typeof createLogStore>;

/** Deletes the logs of an app, a little at a time, once its credentials are gone. */
/** What was kept to know the requests that come again, of credentials that are no longer there. */
export const forgetRequests = (db: DB, exists: (credentialId: string) => boolean) => {
  const ids = db.prepare("SELECT DISTINCT credential_id id FROM backend_log_requests").all() as { id: string }[];
  const forget = db.prepare("DELETE FROM backend_log_requests WHERE credential_id = ?");
  for (const { id } of ids) if (!exists(id)) forget.run(id);
};

export const eraseBackendLogs = function* (db: DB, appId: string): Generator<void, void> {
  const sources = (db.prepare("SELECT id FROM backend_log_sources WHERE app_id = ?").all(appId) as { id: number }[]).map(
    (s) => s.id,
  );
  const chunk = db.prepare(
    "DELETE FROM backend_logs WHERE id IN (SELECT id FROM backend_logs WHERE source_id = ? ORDER BY time_us LIMIT 1000)",
  );
  for (const id of sources)
    while (Number(chunk.run(id).changes) > 0) {
      yield;
    }
  db.prepare("DELETE FROM backend_log_sources WHERE app_id = ?").run(appId);
};
