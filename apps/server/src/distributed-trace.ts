// Reads both sides of a trace and joins them (protocol/distributed-traces.md). It runs in the query workers.
import type { BackendSpan } from "./backend-links.ts";
import { KINDS } from "./backend-trace-schemas.ts";
import { type DB, parse, snapshot } from "./db.ts";
import {
  type DistributedTrace,
  JOIN_LIMITS as LIMITS,
  type JoinedAppSpan,
  type JoinedBackendSpan,
  type JoinedRequest,
  type MissingApp,
  type MissingBackend,
} from "./distributed-trace-schemas.ts";
import { answerOf, createJoiner, groupBy, type Placed } from "./trace-join.ts";
import type { TelemetryLinks } from "./telemetry-reads.ts";
import { DAY } from "./util.ts";

type AppRow = {
  span_id: string;
  parent_span_id: string | null;
  name: string;
  ts: number;
  value: number;
  status: "ok" | "error" | null;
  attrs: string | null;
  platform: string | null;
  app_version: string | null;
  session_id: string | null;
  user_key: string | null;
  propagated: number | null;
};
const round = (ms: number) => Math.round(ms * 1_000) / 1_000;
const textOf = (value: unknown) => (typeof value === "string" ? value : null);

const backendSpan = ({ span, offsetMs, placed }: Placed<BackendSpan>): JoinedBackendSpan => ({
  side: "backend",
  spanId: span.spanId,
  parentSpanId: span.parentId,
  name: span.name,
  offsetMs: round(offsetMs),
  durationMs: round(span.durationMs),
  status: span.error ? "error" : null,
  attrs: span.attrs,
  service: span.service,
  environment: span.environment,
  version: span.version,
  kind: KINDS[span.kind] ?? "internal",
  placed,
});

/** Parents before their children. Spans that are each other's parents go last. */
const inOrder = (spans: readonly JoinedAppSpan[]) => {
  const ids = new Set(spans.map((s) => s.spanId));
  const children = groupBy(spans, (s) => (s.parentSpanId !== null && ids.has(s.parentSpanId) ? s.parentSpanId : ""));
  const ordered = new Set<JoinedAppSpan>();
  const stack = (children.get("") ?? []).toReversed();
  for (let s = stack.pop(); s; s = stack.pop()) {
    if (ordered.has(s)) continue;
    ordered.add(s);
    stack.push(...(children.get(s.spanId) ?? []).toReversed());
  }
  return [...ordered, ...spans.filter((s) => !ordered.has(s))];
};

export const createDistributedTraces = (
  db: DB,
  {
    links,
    isDown,
    days,
    now,
  }: {
    links: TelemetryLinks;
    /** Whether the file with the spans of the backends cannot be read now. */
    isDown: () => boolean;
    days: number;
    now: () => number;
  },
) => {
  // In the order that they came: whoever repeats the id of a span later does not replace it.
  const read = db.prepare(
    `SELECT span_id, parent_span_id, name, ts, value, status, attrs, platform, app_version, session_id, user_key, propagated
     FROM perf WHERE app_id = ? AND trace_id = ? AND span_id IS NOT NULL ORDER BY rowid LIMIT ${LIMITS.appSpans}`,
  );
  const total = db.prepare("SELECT COUNT(*) n FROM perf WHERE app_id = ? AND trace_id = ? AND span_id IS NOT NULL");

  const missingBackend = (appId: string, row: AppRow, httpStatus: number | null, omitted: boolean): MissingBackend[] => {
    if (row.propagated === 0) return ["no_context"];
    const unknown: MissingBackend[] = row.propagated === null ? ["context_unknown"] : [];
    if (isDown()) return [...unknown, "unavailable"];
    if (!links.exists(appId)) return [...unknown, "no_backend_telemetry"];
    const age = now() - row.ts;
    if (age > days * DAY) return [...unknown, "expired"];
    return [
      ...unknown,
      ...(omitted ? (["omitted"] as const) : []),
      ...(age < LIMITS.arrivingMs ? (["still_arriving"] as const) : []),
      ...(httpStatus === 0 ? (["network"] as const) : []),
      "sampled_out",
      "not_instrumented",
      "not_stored",
    ];
  };

  const missingApp = (top: readonly BackendSpan[], startMs: number, omitted: boolean): MissingApp[] => {
    const orphans = top.some((s) => s.parentId !== null);
    return [
      ...(top.some((s) => s.parentId === null) ? (["no_parent"] as const) : []),
      ...(orphans ? (["parent_missing", "not_recorded"] as const) : []),
      ...(orphans && now() - startMs < LIMITS.arrivingMs ? (["still_arriving"] as const) : []),
      ...(orphans ? (["deleted", "other_caller"] as const) : []),
      ...(orphans && omitted ? (["omitted"] as const) : []),
    ];
  };

  /** Null when neither side has it in this app. */
  const get = (appId: string, traceId: string): DistributedTrace | null =>
    snapshot(db, () => {
      const every = read.all(appId, traceId) as AppRow[];
      const omittedApp = every.length < LIMITS.appSpans ? 0 : (total.get(appId, traceId) as { n: number }).n - every.length;
      const rows = new Map<string, AppRow>();
      for (const row of every) if (!rows.has(row.span_id)) rows.set(row.span_id, row);
      const backend = links.trace(appId, traceId, LIMITS.backendSpans);
      if (rows.size === 0 && backend.spans.length === 0) return null;

      const startOf = (r: AppRow) => r.ts - Math.max(0, r.value);
      const start = [...rows.values()].reduce((min, r) => Math.min(min, startOf(r)), Infinity);
      const appSpans = [...rows.values()]
        .sort((a, b) => startOf(a) - startOf(b) || a.ts - b.ts)
        .map((r): JoinedAppSpan => ({
          side: "app",
          spanId: r.span_id,
          parentSpanId: r.parent_span_id,
          name: r.name,
          offsetMs: round(startOf(r) - start),
          durationMs: round(Math.max(0, r.value)),
          status: r.status,
          attrs: parse(r.attrs) ?? {},
          platform: r.platform,
          appVersion: r.app_version,
          sessionId: r.session_id,
        }));

      const joiner = createJoiner(backend.spans);
      const spans: DistributedTrace["spans"] = [];
      const requests: JoinedRequest[] = [];
      for (const span of inOrder(appSpans)) {
        spans.push(span);
        const row = rows.get(span.spanId)!;
        const joined = joiner.take(span.spanId, span.offsetMs, span.durationMs);
        if (joined) spans.push(...joined.spans.map(backendSpan));
        if (!joined && span.name !== "http.request") continue;
        const httpStatus = typeof span.attrs.status === "number" ? span.attrs.status : null;
        requests.push({
          spanId: span.spanId,
          name: span.name,
          method: textOf(span.attrs.method),
          host: textOf(span.attrs.host),
          path: textOf(span.attrs.path),
          httpStatus,
          durationMs: span.durationMs,
          propagated: row.propagated === null ? null : row.propagated === 1,
          session: row.session_id !== null && row.user_key !== null ? { id: row.session_id, userKey: row.user_key } : null,
          backend: joined
            ? {
                state: "received",
                services: [...new Set(joined.spans.map((s) => s.span.service))].sort(),
                entries: joined.entries.length,
                spans: joined.spans.length,
                errors: joined.spans.filter((s) => s.span.error).length,
                durationMs: round(joined.durationMs),
                outsideMs: joined.durationMs > span.durationMs ? null : round(span.durationMs - joined.durationMs),
                answer: answerOf({
                  httpStatus,
                  durationMs: span.durationMs,
                  backendMs: joined.durationMs,
                  backendFailed: joined.entries.some((s) => s.error),
                }),
              }
            : { state: "not_received", reasons: missingBackend(appId, row, httpStatus, backend.omitted > 0) },
        });
      }

      const rest = joiner.rest();
      const endOf = (list: readonly { offsetMs: number; durationMs: number }[]) =>
        round(list.reduce((max, s) => Math.max(max, s.offsetMs + s.durationMs), 0));
      const unlinked = rest?.spans.map(backendSpan);
      return {
        traceId,
        app:
          rows.size === 0
            ? null
            : {
                startedAt: Math.max(0, Math.round(start)),
                spans: rows.size,
                omittedSpans: omittedApp,
                repeatedSpans: every.length - rows.size,
              },
        backend:
          backend.spans.length === 0
            ? null
            : {
                spans: backend.spans.length,
                omittedSpans: backend.omitted,
                services: [...new Set(backend.spans.map((s) => s.service))].sort(),
              },
        durationMs: endOf(spans),
        requests,
        spans,
        unlinked:
          rest && unlinked
            ? {
                startedAt: Math.max(0, Math.floor(rest.startMs)),
                durationMs: endOf(unlinked),
                reasons: missingApp(rest.top, rest.startMs, omittedApp + backend.omitted > 0),
                spans: unlinked,
              }
            : null,
      };
    });

  return { get };
};
export type DistributedTraces = ReturnType<typeof createDistributedTraces>;
