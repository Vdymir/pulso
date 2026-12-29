// One trace with the requests of an app and the spans of its backends under them (protocol/distributed-traces.md).
// protocol/generate.mjs derives the JSON Schema.
import { z } from "zod";
import { BACKEND_LIMITS, KINDS } from "./backend-trace-schemas.ts";

export const JOIN_LIMITS = {
  /** Spans of each side that are read and answered. */
  appSpans: 1_000,
  backendSpans: BACKEND_LIMITS.shownSpans,
  /** Telemetry of a request this recent may well be on its way. */
  arrivingMs: 10 * 60_000,
} as const;

/** Why no span of a backend came under a request. They are possibilities, except the first, third and fourth ones. */
export const MISSING_BACKEND = [
  "no_context", // The SDK did not give the request a `traceparent`.
  "context_unknown", // The SDK does not say whether it did: it is an older one, or the app lists no origins.
  "no_backend_telemetry", // No backend sends spans to this app.
  "expired", // Older than what the server keeps of backends.
  "still_arriving",
  "network", // There was no answer, so the request may not have left the phone.
  "sampled_out", // The backend, or a Collector, did not keep the trace.
  "not_instrumented", // What answered does not continue traces: a proxy, a cache or a service without OpenTelemetry.
  "not_stored", // Pulso refused it, because of a limit or a credential.
  "omitted", // The trace has more spans than this answer looks at.
  "unavailable", // Pulso cannot read the file with the spans of the backends now.
] as const;
export type MissingBackend = (typeof MISSING_BACKEND)[number];

/** Why some spans of the backends are under no span of the app. */
export const MISSING_APP = [
  "no_parent", // The backend began the trace itself, as when no `traceparent` came.
  "parent_missing", // Its parent is another span, which has not come from anywhere.
  "not_recorded", // The app had no consent for performance, or sampled it out.
  "still_arriving",
  "deleted", // The data of the person expired or was erased.
  "other_caller", // Something else than this app called the backend.
  "omitted",
] as const;
export type MissingApp = (typeof MISSING_APP)[number];

export const TRACE_ANSWERS = [
  "backend_failed", // The request failed, and the backend says that it did.
  "lost_after_backend", // The backend got the request, and the app got no answer.
  "failed_between", // The app got an error that the backend did not report: a proxy, or a span without its status.
  "mostly_backend", // Two thirds of the time or more were in the backend.
  "mostly_outside", // One third or less were: the network, proxies, queues, and what the app did.
  "both",
  "unknown",
] as const;
export type TraceAnswer = (typeof TRACE_ANSWERS)[number];

const count = z.int().min(0);
const time = z.int().min(0);
const milliseconds = z.number().min(0);
const attributes = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

const span = {
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  name: z.string(),
  offsetMs: milliseconds,
  durationMs: milliseconds,
  status: z.enum(["ok", "error"]).nullable(),
  attrs: attributes,
};
const backendSpan = z.object({
  side: z.literal("backend"),
  ...span,
  service: z.string(),
  environment: z.string(),
  version: z.string().nullable(),
  kind: z.enum(KINDS),
  /**
   * How its place under its parent is known. `clock`: both used one clock. `centered`: they did not, so it is in the
   * middle, as if going and coming back took the same. `start`: it lasts longer than its parent.
   */
  placed: z.enum(["clock", "centered", "start"]),
});
export type JoinedBackendSpan = z.infer<typeof backendSpan>;
const appSpan = z.object({
  side: z.literal("app"),
  ...span,
  platform: z.string().nullable(),
  appVersion: z.string().nullable(),
  sessionId: z.string().nullable(),
});
export type JoinedAppSpan = z.infer<typeof appSpan>;

const requestSchema = z.object({
  spanId: z.string(),
  name: z.string(),
  method: z.string().nullable(),
  host: z.string().nullable(),
  path: z.string().nullable(),
  /** 0 when there was no answer. */
  httpStatus: z.number().nullable(),
  durationMs: milliseconds,
  /** Whether the SDK gave the request a `traceparent`. Null when it does not say. */
  propagated: z.boolean().nullable(),
  /** Where it happened. Whoever can read the sessions of the app can read this. */
  session: z.object({ id: z.string(), userKey: z.string() }).nullable(),
  backend: z.discriminatedUnion("state", [
    z.object({
      state: z.literal("received"),
      services: z.array(z.string()),
      /** Spans right under the request. More than one means retries, or several services. */
      entries: count,
      /** Spans under them. */
      spans: count,
      errors: count,
      /** From the clock of the backend, counting once what overlaps. */
      durationMs: milliseconds,
      /** The rest of the request. Null when the backend says that it took longer than the request. */
      outsideMs: milliseconds.nullable(),
      answer: z.enum(TRACE_ANSWERS),
    }),
    z.object({
      /** It does not say that the backend did nothing. */
      state: z.literal("not_received"),
      reasons: z.array(z.enum(MISSING_BACKEND)),
    }),
  ]),
});
export type JoinedRequest = z.infer<typeof requestSchema>;

/** What GET /api/apps/:appId/distributed-traces/:traceId answers. */
export const distributedTraceSchema = z.object({
  traceId: z.string(),
  /** Null when no span of the app came. `startedAt` is of the clock of the phone. */
  app: z.object({ startedAt: time, spans: count, omittedSpans: count, repeatedSpans: count }).nullable(),
  /** Null when no span of a backend came. */
  backend: z.object({ spans: count, omittedSpans: count, services: z.array(z.string()) }).nullable(),
  /** From the start of the first span of the app to the end of the last one that is placed. */
  durationMs: milliseconds,
  /** The requests of the app, and any other span of it with a backend under it. */
  requests: z.array(requestSchema),
  /** Parents before their children. `offsetMs` counts from the start of the app, and in backend spans it is an estimate. */
  spans: z.array(z.discriminatedUnion("side", [appSpan, backendSpan])),
  /** Spans of backends under no span of the app. Their times are of the clocks of the backends, and only compare here. */
  unlinked: z
    .object({
      startedAt: time,
      durationMs: milliseconds,
      reasons: z.array(z.enum(MISSING_APP)),
      spans: z.array(backendSpan),
    })
    .nullable(),
});
export type DistributedTrace = z.infer<typeof distributedTraceSchema>;
