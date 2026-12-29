// The spans and the logs of the backends in the export of a person: the ones of a request of theirs, and nothing else.
import type { BackendLinks } from "./backend-links.ts";
import type { BackendLogLinks } from "./backend-log-links.ts";
import type { DB } from "./db.ts";
import { userKeys } from "./erase.ts";
import { createJoiner, groupBy } from "./trace-join.ts";

const LIMITS = { requests: 2_000, spans: 5_000, logs: 5_000, perTrace: 1_000 };
const NOTE =
  "Spans that backends sent to Pulso about the requests of this person, joined by trace and parent span. They carry no user " +
  "id. Spans that never came, or that expired, are not here, and what the backends keep in other systems is not either.";

const LOG_NOTE =
  "Logs that backends sent to Pulso in the traces of the requests of this person. They carry no user id. A log without a " +
  "trace may also speak of this person, and nothing in Pulso can tell: look for it with the search of logs. Logs that " +
  "expired, or that the backends keep in other systems, are not here either.";

/** It reads up to 2,000 traces, so it runs in a query worker, like the rest of the export. */
export const exportBackend = (
  db: DB,
  links: { readonly spans: BackendLinks; readonly logs: BackendLogLinks },
  appId: string,
  userId: string,
) => {
  const [withSpans, withLogs] = [links.spans.exists(appId), links.logs.exists(appId)];
  if (!withSpans && !withLogs) return { backendSpans: null, backendLogs: null };
  const keys = JSON.stringify([...userKeys(db, appId, userId)]);
  const rows = db
    .prepare(
      `SELECT trace_id traceId, span_id spanId, value FROM perf WHERE app_id = ? AND user_key IN (SELECT value FROM json_each(?))
         AND trace_id IS NOT NULL AND span_id IS NOT NULL ORDER BY ts DESC LIMIT ${LIMITS.requests + 1}`,
    )
    .all(appId, keys) as { traceId: string; spanId: string; value: number }[];
  const ofOthers = db.prepare(
    `SELECT 1 FROM perf WHERE app_id = ? AND trace_id = ? AND COALESCE(user_key, '') NOT IN (SELECT value FROM json_each(?)) LIMIT 1`,
  );
  const all = rows.length > LIMITS.requests;
  let [spansCut, logsCut] = [all, all];
  const [spans, logs]: [object[], object[]] = [[], []];
  for (const [traceId, own] of groupBy(rows.slice(0, LIMITS.requests), (r) => r.traceId)) {
    const [spansLeft, logsLeft] = [
      withSpans && !(spansCut && spans.length >= LIMITS.spans),
      withLogs && logs.length <= LIMITS.logs,
    ];
    if (!spansLeft && !logsLeft) break;
    const found = logsLeft ? links.logs.trace(appId, traceId, LIMITS.perTrace + 1) : [];
    logsCut ||= found.length > LIMITS.perTrace;
    // The spans may be a sample. A log of a span that did not come is theirs when nobody else has something in the trace.
    const only = found.length > 0 && ofOthers.get(appId, traceId, keys) === undefined;
    const backend =
      spansLeft || (withSpans && found.length > 0 && !only)
        ? links.spans.trace(appId, traceId, LIMITS.perTrace)
        : { spans: [], omitted: 0 };
    spansCut ||= backend.omitted > 0;
    /** The spans of the person: their requests, and what the backends did under them. */
    const theirs = new Set(own.map((r) => r.spanId));
    if (backend.spans.length > 0) {
      const joiner = createJoiner(backend.spans);
      for (const { spanId, value } of own)
        for (const { span } of joiner.take(spanId, 0, Math.max(0, value))?.spans ?? []) {
          theirs.add(span.spanId);
          if (spans.length >= LIMITS.spans) {
            spansCut = true;
            continue;
          }
          spans.push({
            trace_id: traceId,
            span_id: span.spanId,
            parent_span_id: span.parentId,
            ts: Math.floor(span.startMs),
            duration_ms: span.durationMs,
            service: span.service,
            environment: span.environment,
            name: span.name,
            status: span.error ? "error" : null,
            attrs: span.attrs,
          });
        }
    }
    for (const log of found.slice(0, LIMITS.perTrace)) {
      if (!only && (log.spanId === null || !theirs.has(log.spanId))) continue;
      logs.push({
        trace_id: traceId,
        span_id: log.spanId,
        ts: log.atMs,
        level: log.level,
        service: log.service,
        environment: log.environment,
        logger: log.logger,
        event: log.event,
        error_type: log.errorType,
        message: log.text,
      });
    }
  }
  logsCut ||= logs.length > LIMITS.logs;
  return {
    backendSpans: withSpans ? { note: NOTE, truncated: spansCut, spans } : null,
    backendLogs: withLogs ? { note: LOG_NOTE, truncated: logsCut, logs: logs.slice(0, LIMITS.logs) } : null,
  };
};
