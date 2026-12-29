// What the rest of the server needs to know about the spans of the backends to join them with the ones of the apps. Only
// this file reads both the ids of a trace of an app and the tables of the backends, which are in another file.
import { readAttributes } from "./backend-span-fields.ts";
import { type DB, parse, tx } from "./db.ts";
import { groupBy, type ServerSpan } from "./trace-join.ts";

export interface BackendSpan extends ServerSpan {
  readonly service: string;
  readonly environment: string;
  readonly version: string | null;
  readonly name: string;
  readonly attrs: Record<string, string | number>;
}
/** A span of an app, by its ids. */
export interface AppSpanRef {
  readonly traceId: string;
  readonly spanId: string;
}
export interface Reached {
  readonly services: string[];
  readonly operation: string;
  readonly spans: number;
  readonly durationMs: number;
  readonly error: boolean;
}
type Source = { id: number; environment: string; service: string };
type Row = {
  source_id: number;
  span_id: Uint8Array;
  parent_id: Uint8Array | null;
  name: string;
  kind: number;
  start_us: number;
  duration_us: number;
  error: number;
  version: string | null;
  attributes: string | null;
};
/** Traces in one transaction. */
const UNLINKED = 20;
const hex = (id: Uint8Array) => Buffer.from(id).toString("hex");
const blob = (id: string) => Buffer.from(id, "hex");
const isTrace = (id: string) => /^[0-9a-f]{32}$/.test(id);
const isSpan = (id: string) => /^[0-9a-f]{16}$/.test(id);

export const createBackendLinks = (db: DB) => {
  const MINE = "source_id IN (SELECT id FROM backend_sources WHERE app_id = ?)";
  const q = {
    any: db.prepare("SELECT 1 FROM backend_sources WHERE app_id = ? LIMIT 1"),
    sources: db.prepare("SELECT id, environment, service FROM backend_sources WHERE app_id = ?"),
    count: db.prepare(`SELECT COUNT(*) n FROM backend_spans WHERE trace_id = ? AND ${MINE}`),
    // Where the trace enters a service goes first, because that is what joins it with the app.
    trace: db.prepare(
      `SELECT s.source_id, s.span_id, s.parent_id, o.name, o.kind, s.start_us, s.duration_us, s.error, s.version, s.attributes
       FROM backend_spans s JOIN backend_operations o ON o.id = s.operation_id
       WHERE s.trace_id = ? AND s.${MINE} ORDER BY s.entry DESC, s.start_us, s.span_id LIMIT ?`,
    ),
    under: db.prepare(
      `SELECT s.source_id, o.name, s.duration_us, s.error FROM backend_spans s JOIN backend_operations o ON o.id = s.operation_id
       WHERE s.trace_id = ? AND s.parent_id = ? AND s.${MINE} ORDER BY s.duration_us DESC LIMIT 20`,
    ),
    has: db.prepare(`SELECT 1 FROM backend_spans WHERE trace_id = ? AND ${MINE} LIMIT 1`),
    unlink: db.prepare(
      `UPDATE backend_spans SET trace_id = ?,
         parent_id = CASE WHEN lower(hex(parent_id)) IN (SELECT value FROM json_each(?)) THEN NULL ELSE parent_id END
       WHERE trace_id = ? AND ${MINE}`,
    ),
  };
  const sourcesOf = (appId: string) => new Map((q.sources.all(appId) as Source[]).map((s) => [s.id, s]));

  /** Whether some backend sends its spans to this app. */
  const exists = (appId: string) => Boolean(q.any.get(appId));

  const trace = (appId: string, traceId: string, limit: number): { spans: BackendSpan[]; omitted: number } => {
    const sources = sourcesOf(appId);
    if (sources.size === 0 || !isTrace(traceId)) return { spans: [], omitted: 0 };
    const rows = q.trace.all(blob(traceId), appId, limit) as Row[];
    const total = rows.length < limit ? rows.length : (q.count.get(blob(traceId), appId) as { n: number }).n;
    return {
      omitted: total - rows.length,
      spans: rows.map((s) => {
        const { service, environment } = sources.get(s.source_id)!;
        return {
          sourceId: s.source_id,
          spanId: hex(s.span_id),
          parentId: s.parent_id && hex(s.parent_id),
          kind: s.kind,
          startMs: s.start_us / 1_000,
          durationMs: s.duration_us / 1_000,
          error: s.error === 1,
          service,
          environment,
          version: s.version,
          name: s.name,
          attrs: readAttributes(parse(s.attributes)),
        };
      }),
    };
  };

  /** What came right under each of those spans. The ones with nothing are not in the answer. */
  const reached = (appId: string, refs: readonly AppSpanRef[]): Map<string, Reached> => {
    const sources = sourcesOf(appId);
    const found = new Map<string, Reached>();
    if (sources.size === 0) return found;
    for (const { traceId, spanId } of refs) {
      if (!isTrace(traceId) || !isSpan(spanId)) continue;
      const rows = q.under.all(blob(traceId), blob(spanId), appId) as Pick<Row, "source_id" | "name" | "duration_us" | "error">[];
      const longest = rows[0];
      if (!longest) continue;
      found.set(`${traceId}:${spanId}`, {
        services: [...new Set(rows.map((r) => sources.get(r.source_id)!.service))].sort(),
        operation: longest.name,
        spans: rows.length,
        durationMs: longest.duration_us / 1_000,
        error: rows.some((r) => r.error === 1),
      });
    }
    return found;
  };

  /** Which of those traces have something of a backend. */
  const present = (appId: string, traceIds: Iterable<string>) => {
    const found = new Set<string>();
    if (!exists(appId)) return found;
    for (const id of new Set(traceIds)) if (isTrace(id) && q.has.get(blob(id), appId)) found.add(id);
    return found;
  };

  /**
   * Makes the spans of the backends impossible to tie to a person whose data is erased. They keep their figures, and get
   * another trace id, because the old one may be written down elsewhere, such as in an export or a log. It pauses after some.
   */
  const unlink = function* (appId: string, refs: Iterable<AppSpanRef>): Generator<void, void> {
    if (!exists(appId)) return;
    const waiting = [...groupBy(refs, (ref) => ref.traceId)].filter(([traceId]) => isTrace(traceId));
    for (let from = 0; from < waiting.length; from += UNLINKED) {
      tx(db, () => {
        for (const [traceId, own] of waiting.slice(from, from + UNLINKED))
          q.unlink.run(
            crypto.getRandomValues(new Uint8Array(16)),
            JSON.stringify(own.map((ref) => ref.spanId)),
            blob(traceId),
            appId,
          );
      });
      yield;
    }
  };

  return { exists, trace, reached, present, unlink };
};
export type BackendLinks = ReturnType<typeof createBackendLinks>;
