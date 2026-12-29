// What the same person did in the same session shortly before an error: requests and traces. Being close in time does
// not make them its cause, so whatever is concluded from them goes in the inferences.
import type { TelemetryLinks } from "./telemetry-reads.ts";
import { type DB, parse } from "./db.ts";
import type { Cleaner } from "./issue-diagnostic-privacy.ts";
import type { DiagnosticFacts, DiagnosticHttp } from "./issue-diagnostic-schemas.ts";
import { reader } from "./metrics-base.ts";

const BEFORE_MS = 5 * 60_000;
/** What was still running when the error happened is recorded when it ends. */
const AFTER_MS = 60_000;
const MAX_REQUESTS = 20;
const MAX_TRACES = 3;
const MAX_SPANS = 40;

export interface Moment {
  appId: string;
  sessionId: string | null;
  userKey: string | null;
  at: number;
  /** Records before this should be gone by now, even if the sweep has not run yet. */
  keptSince: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The only attributes that are read: anything else, such as a body somebody attached, is ignored. */
const httpOf = (attrs: unknown, clean: Cleaner): DiagnosticHttp => {
  const a = parse<Record<string, unknown>>(attrs) ?? {};
  const status = typeof a.status === "number" || typeof a.status === "string" ? Number(a.status) : Number.NaN;
  return {
    method: typeof a.method === "string" && /^[A-Z]{1,16}$/i.test(a.method) ? a.method.toUpperCase() : null,
    host: clean.host(a.host),
    path: clean.path(a.path),
    status: Number.isInteger(status) && status >= 0 && status <= 999 ? status : null,
  };
};

export const createDiagnosticContext = (db: DB, links: TelemetryLinks) => {
  const { all } = reader(db);
  // Two people can share a session, and only the records of the one who had the error belong here. Unary + keeps SQLite
  // on the index of the session.
  const IN_SESSION = "app_id = ? AND session_id = ? AND +user_key IS ? AND ts BETWEEN ? AND ?";

  /** `truncated` has the JSON pointers of the lists that do not have everything. */
  const read = (moment: Moment, clean: Cleaner): Pick<DiagnosticFacts, "network" | "traces"> & { truncated: string[] } => {
    const { appId, sessionId, userKey, at, keptSince } = moment;
    if (!sessionId)
      return {
        network: { status: "no_session", requests: [] },
        traces: { status: "no_session", items: [] },
        truncated: [],
      };
    const scope = [appId, sessionId, userKey, Math.max(at - BEFORE_MS, keptSince), at + AFTER_MS] as string[];

    const latest = all(
      `SELECT ts, value, attrs, trace_id, span_id, propagated FROM perf WHERE ${IN_SESSION} AND name = 'http.request' AND ts - value <= ?
       ORDER BY ts - value DESC, rowid DESC LIMIT ${MAX_REQUESTS + 1}`,
      ...scope,
      at,
    );
    const shown = latest.slice(0, MAX_REQUESTS);
    const reached = links.reached(
      appId,
      shown.map((r) => ({ traceId: String(r.trace_id), spanId: String(r.span_id) })),
    );
    const hasBackend = links.exists(appId);
    const backendOf = (r: (typeof shown)[number]) => {
      const found = reached.get(`${String(r.trace_id)}:${String(r.span_id)}`);
      return found ? { ...found, operation: clean.text(found.operation, 120) } : null;
    };
    const requests = shown
      .map((r) => ({
        ...httpOf(r.attrs, clean),
        startedBeforeMs: round(at - (Number(r.ts) - Number(r.value))),
        durationMs: round(Number(r.value)),
        traceId: (r.trace_id as string | null) ?? null,
        ...(r.propagated === null ? {} : { propagated: r.propagated === 1 }),
        ...(hasBackend ? { backend: backendOf(r) } : {}),
      }))
      .toReversed();

    // A request alone is a trace of one span, which `network` already has.
    const found = all(
      `SELECT trace_id, MIN(ts - value) start, MAX(ts) end, COUNT(*) spans FROM perf
       WHERE ${IN_SESSION} AND trace_id IS NOT NULL AND unit = 'ms' GROUP BY trace_id
       HAVING start <= ? AND SUM(name <> 'http.request') > 0 ORDER BY end >= ? DESC, end DESC LIMIT ${MAX_TRACES + 1}`,
      ...scope,
      at,
      at,
    );
    const traces = found.slice(0, MAX_TRACES).map((t) => {
      const start = Number(t.start);
      const end = Number(t.end);
      const spans = all(
        `SELECT span_id, parent_span_id, name, ts, value, status, attrs FROM perf
         WHERE ${IN_SESSION} AND trace_id = ? AND unit = 'ms' ORDER BY ts - value, ts LIMIT ${MAX_SPANS}`,
        ...scope,
        t.trace_id,
      );
      return {
        traceId: String(t.trace_id),
        startedBeforeMs: round(at - start),
        durationMs: round(end - start),
        runningAtError: end >= at,
        spanCount: Number(t.spans),
        spans: spans.map((s) => ({
          spanId: String(s.span_id),
          parentSpanId: (s.parent_span_id as string | null) ?? null,
          name: clean.text(s.name, 120),
          offsetMs: round(Number(s.ts) - Number(s.value) - start),
          durationMs: round(Number(s.value)),
          status: (s.status as "ok" | "error" | null) ?? null,
          ...(s.name === "http.request" ? { http: httpOf(s.attrs, clean) } : {}),
        })),
      };
    });
    return {
      network: { status: requests.length ? "available" : "none_recorded", requests },
      traces: { status: traces.length ? "available" : "none_recorded", items: traces },
      truncated: [
        ...(latest.length > MAX_REQUESTS ? ["/facts/network/requests"] : []),
        ...(found.length > MAX_TRACES ? ["/facts/traces/items"] : []),
        ...traces.flatMap((t, i) => (t.spanCount > t.spans.length ? [`/facts/traces/items/${i}/spans`] : [])),
      ],
    };
  };

  return { read };
};
