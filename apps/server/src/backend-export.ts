// The spans of the backends in the export of a person: the ones that continued a request of theirs, and nothing else.
import type { BackendLinks } from "./backend-links.ts";
import type { DB } from "./db.ts";
import { userKeys } from "./erase.ts";
import { createJoiner, groupBy } from "./trace-join.ts";

const LIMITS = { requests: 2_000, spans: 5_000, perTrace: 1_000 };
const NOTE =
  "Spans that backends sent to Pulso about the requests of this person, joined by trace and parent span. They carry no user " +
  "id. Spans that never came, or that expired, are not here, and what the backends keep in other systems is not either.";

/** Null when no backend sends spans to the app. */
export const exportBackendSpans = (db: DB, links: BackendLinks, appId: string, userId: string) => {
  if (!links.exists(appId)) return null;
  const keys = JSON.stringify([...userKeys(db, appId, userId)]);
  const rows = db
    .prepare(
      `SELECT trace_id traceId, span_id spanId, value FROM perf WHERE app_id = ? AND user_key IN (SELECT value FROM json_each(?))
         AND trace_id IS NOT NULL AND span_id IS NOT NULL ORDER BY ts DESC LIMIT ${LIMITS.requests + 1}`,
    )
    .all(appId, keys) as { traceId: string; spanId: string; value: number }[];
  let truncated = rows.length > LIMITS.requests;
  const spans: object[] = [];
  for (const [traceId, own] of groupBy(rows.slice(0, LIMITS.requests), (r) => r.traceId)) {
    const backend = links.trace(appId, traceId, LIMITS.perTrace);
    if (backend.spans.length === 0) continue;
    truncated ||= backend.omitted > 0;
    const joiner = createJoiner(backend.spans);
    for (const { spanId, value } of own)
      for (const { span } of joiner.take(spanId, 0, Math.max(0, value))?.spans ?? []) {
        if (spans.length >= LIMITS.spans) return { note: NOTE, truncated: true, spans };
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
  return { note: NOTE, truncated, spans };
};
