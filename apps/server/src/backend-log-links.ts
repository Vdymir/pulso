// What ties the logs of the backends to a person: the traces of their requests, and nothing else. Only the ids of the traces
// come in, because these tables are in the file of the telemetry.
import { levelOf } from "./backend-log-levels.ts";
import { type DB, tx } from "./db.ts";

/** Half of a SHA-256. It says nothing about the id to whoever does not have it. */
export const traceHash = (id: Uint8Array) => Bun.CryptoHasher.hash("sha256", id).subarray(0, 16);

export interface TraceLog {
  readonly id: number;
  readonly atMs: number;
  readonly spanId: string | null;
  readonly service: string;
  readonly environment: string;
  readonly level: string;
  readonly logger: string | null;
  readonly event: string | null;
  readonly errorType: string | null;
  readonly text: string | null;
}
type Row = Record<"logger" | "event" | "error_type" | "service" | "environment" | "group_text", string> & {
  id: number;
  time_us: number;
  severity: number;
  span_id: Uint8Array | null;
  text: string | null;
};
/** Traces in one transaction. */
const UNLINKED = 20;
const isTrace = (id: string) => /^[0-9a-f]{32}$/.test(id);

export const createBackendLogLinks = (
  db: DB,
  // Whoever only reads needs neither.
  { now = () => 0, mayCome = () => false }: { now?: () => number; mayCome?: (appId: string) => boolean } = {},
) => {
  const MINE = "source_id IN (SELECT id FROM backend_log_sources WHERE app_id = ?)";
  const q = {
    any: db.prepare("SELECT 1 FROM backend_log_sources WHERE app_id = ? LIMIT 1"),
    trace: db.prepare(
      `SELECT l.id, l.time_us, l.severity, l.span_id, l.text, g.text group_text, g.logger, g.event, g.error_type, s.service,
         s.environment
       FROM backend_logs l JOIN backend_log_groups g ON g.id = l.group_id JOIN backend_log_sources s ON s.id = l.source_id
       WHERE l.trace_id = ? AND l.${MINE} ORDER BY l.time_us, l.id LIMIT ?`,
    ),
    texts: db.prepare(
      `SELECT source_id, SUM(length(CAST(text AS BLOB))) size FROM backend_logs WHERE trace_id = ? AND ${MINE} GROUP BY source_id`,
    ),
    shrink: db.prepare("UPDATE backend_log_sources SET bytes = bytes - ? WHERE id = ?"),
    unlink: db.prepare(`UPDATE backend_logs SET trace_id = NULL, span_id = NULL, text = NULL WHERE trace_id = ? AND ${MINE}`),
    remember: db.prepare("INSERT OR REPLACE INTO backend_log_erased (app_id, trace_hash, at) VALUES (?, ?, ?)"),
  };

  /** Whether some backend sends its logs to this app. */
  const exists = (appId: string) => Boolean(q.any.get(appId));

  /** The first logs of a trace, by their time. */
  const trace = (appId: string, traceId: string, limit: number): TraceLog[] =>
    isTrace(traceId)
      ? (q.trace.all(Buffer.from(traceId, "hex"), appId, limit) as Row[]).map((row) => ({
          id: row.id,
          atMs: Math.floor(row.time_us / 1_000),
          spanId: row.span_id && Buffer.from(row.span_id).toString("hex"),
          service: row.service,
          environment: row.environment,
          level: levelOf(row.severity),
          logger: row.logger || null,
          event: row.event || null,
          errorType: row.error_type || null,
          text: row.text ?? (row.group_text || null),
        }))
      : [];

  /**
   * Leaves the logs of the traces of an erased person without them, and without a message of their own: what stays is the
   * text that similar logs share. Late ones of the same traces, for as long as logs are kept, come in the same way. It pauses after some.
   */
  const unlink = function* (appId: string, traceIds: Iterable<string>): Generator<void, void> {
    if (!exists(appId) && !mayCome(appId)) return;
    const waiting = [...new Set(traceIds)].filter(isTrace);
    for (let from = 0; from < waiting.length; from += UNLINKED) {
      tx(db, () => {
        for (const id of waiting.slice(from, from + UNLINKED)) {
          const bytes = Buffer.from(id, "hex");
          for (const { source_id, size } of q.texts.all(bytes, appId) as { source_id: number; size: number | null }[])
            q.shrink.run(size ?? 0, source_id);
          q.unlink.run(bytes, appId);
          q.remember.run(appId, traceHash(bytes), now());
        }
      });
      yield;
    }
  };

  return { exists, trace, unlink };
};
export type BackendLogLinks = ReturnType<typeof createBackendLogLinks>;
