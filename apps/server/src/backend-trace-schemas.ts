// Limits of what backends send with OTLP, and what the routes about it take and answer (protocol/backend-traces.md).
import { z } from "zod";
import { DEFAULT_LOG_SETTINGS, LEVELS, LOG_TEXTS } from "./backend-log-levels.ts";
import { backendLogTelemetrySchema } from "./backend-log-schemas.ts";
import { REFUSALS, SIGNALS, TELEMETRY_PROBLEMS } from "./backend-signals.ts";
import { identifier } from "./registry-schemas.ts";

export const BACKEND_LIMITS = {
  credentialsPerApp: 20,
  /** Services and environments of one app that may send spans. */
  sourcesPerApp: 50,
  /** Different span names of one service. The rest share one. */
  operationsPerSource: 1_000,
  /** Of one request, as it comes and once it is decompressed. */
  bodyBytes: 8 * 1_048_576,
  decompressedBytes: 16 * 1_048_576,
  /** Requests at the same time, waiting included. */
  requests: 8,
  requestsPerCredential: 4,
  /** How long a body may take to arrive. */
  bodyMs: 30_000,
  /** Clocks of other machines may be ahead by this much. */
  aheadMs: 60 * 60_000,
  defaultSpansPerMinute: 600_000,
  defaultDays: 7,
  defaultMegabytes: 2_048,
  /** A replaced secret still works for this long, at most. */
  overlapHours: 168,
  listed: 50,
  /** Of a trace, and of the operations of a report. */
  shownSpans: 1_000,
  shownOperations: 100,
  /** Spans that a list or a report looks at, the newest ones. */
  scanned: 200_000,
} as const;

/** Why a span is not stored although the rest of its request is. */
export const REJECTIONS = [
  "invalid_id",
  "invalid_time",
  "too_old",
  "in_future",
  "no_service",
  "invalid_service",
  "other_service",
  "other_environment",
  "too_many_services",
  "too_many_spans",
  "storage_full",
] as const;
export type Rejection = (typeof REJECTIONS)[number];

const signals = z
  .array(z.enum(SIGNALS))
  .min(1)
  .max(SIGNALS.length)
  .refine((all) => new Set(all).size === all.length, "Each signal goes once");
/** Of the logs of a credential: from which level on they are stored, and what stays of their text. */
const logSettingsSchema = z.strictObject({
  minLevel: z.enum(LEVELS),
  text: z.enum(LOG_TEXTS),
});

const count = z.int().min(0);
const time = z.int().min(0);
const id = z.string().min(1).max(100);

export const backendCredentialInputSchema = z.strictObject({
  name: identifier,
  environment: identifier,
  /** Null for any service of the environment, as a Collector needs. */
  service: identifier.nullable().default(null),
  signals: signals.default(["traces"]),
  logs: logSettingsSchema
    .partial()
    .default({})
    .transform(({ minLevel = DEFAULT_LOG_SETTINGS.minLevel, text = DEFAULT_LOG_SETTINGS.text }) => ({ minLevel, text })),
});
export type BackendCredentialInput = z.infer<typeof backendCredentialInputSchema>;
/** What it may write from now on. What is missing stays as it was. */
export const backendCredentialChangeSchema = z
  .strictObject({ signals, logs: logSettingsSchema.partial() })
  .partial()
  .refine((change) => Object.keys(change).length > 0, "Nothing to change");
export type BackendCredentialChange = z.infer<typeof backendCredentialChangeSchema>;
export const backendRotationSchema = z.strictObject({
  /** How long the current secret goes on working. */
  overlapHours: z.int().min(0).max(BACKEND_LIMITS.overlapHours).default(24),
});

const credentialSchema = z.object({
  id,
  name: z.string(),
  environment: z.string(),
  service: z.string().nullable(),
  signals: z.array(z.enum(SIGNALS)),
  /** They only matter while `logs` is one of its signals. */
  logs: z.object({ minLevel: z.enum(LEVELS), text: z.enum(LOG_TEXTS) }).optional(),
  /** The first characters of its secret. */
  prefix: z.string(),
  createdAt: time,
  createdBy: z.string().nullable(),
  rotatedAt: time.nullable(),
  lastUsedAt: time.nullable(),
  /** The secret before the last replacement, while it works. */
  previous: z.object({ until: time, lastUsedAt: time.nullable() }).nullable(),
});
export type BackendCredential = z.infer<typeof credentialSchema>;
export const backendCredentialsSchema = z.object({ credentials: z.array(credentialSchema) });

const intakeSchema = z.object({
  /** Requests that were read, and spans of them that were stored, or were already there because they came twice. */
  requests: count,
  accepted: count,
  repeated: count,
  /** Spans that were not stored, and requests that were not read, by reason. */
  rejected: z.partialRecord(z.enum(REJECTIONS), count),
  refused: z.partialRecord(z.enum(REFUSALS), count),
});

export const backendTelemetrySchema = z.object({
  /** False when whoever runs the server turned the reception off. */
  enabled: z.boolean(),
  credentials: count,
  retentionDays: count,
  limits: z.object({
    spansPerMinute: z.object({ server: count, app: count, credential: count }),
    spansPerRequest: count,
    bodyBytes: count,
    decompressedBytes: count,
    services: count,
    operationsPerService: count,
  }),
  /** `full` when nothing more is stored until something expires. Sizes are estimates. */
  storage: z.object({ state: z.enum(["ok", "nearly_full", "full"]), bytes: count, serverBytes: count, maxBytes: count }),
  lastAcceptedAt: time.nullable(),
  lastProblemAt: time.nullable(),
  /** The last 7 days of UTC, today included. */
  week: intakeSchema,
  /** The same about the logs. It is there since the server takes them. */
  logs: backendLogTelemetrySchema.optional(),
  /** The file of the spans and logs. With a `problem` nothing is stored or read, and `moving` are the rows of an upgrade to go. */
  telemetry: z.object({ problem: z.enum(TELEMETRY_PROBLEMS).nullable(), moving: count.nullable() }).optional(),
  sources: z.array(
    z.object({
      environment: z.string(),
      service: z.string(),
      /** The service of the app with those names, if somebody added it. */
      serviceId: id.nullable(),
      spans: count,
      operations: count,
      firstSeenAt: time,
      lastSeenAt: time,
    }),
  ),
});
export type BackendTelemetry = z.infer<typeof backendTelemetrySchema>;

const kind = z.enum(["internal", "server", "client", "producer", "consumer"]);
export const KINDS = ["internal", "internal", "server", "client", "producer", "consumer"] as const;
const milliseconds = z.number().min(0);
const attributes = z.record(z.string(), z.union([z.string(), z.number()]));
const period = {
  from: time,
  to: time,
  /** When there were too many spans to look at, only those from here on count. */
  onlyFrom: time.nullable(),
};

export const backendTracesSchema = z.object({
  ...period,
  traces: z
    .array(
      z.object({
        traceId: z.string(),
        /** The span that matched: where the trace enters a service. */
        spanId: z.string(),
        service: z.string(),
        environment: z.string(),
        operation: z.string(),
        kind,
        startedAt: time,
        durationMs: milliseconds,
        error: z.boolean(),
        /** Of everything that is stored of the trace, up to 1,000 spans. */
        spans: count,
        errors: count,
        services: z.array(z.string()),
      }),
    )
    .max(BACKEND_LIMITS.listed),
});
export type BackendTraces = z.infer<typeof backendTracesSchema>;

export const backendTraceSchema = z.object({
  traceId: z.string(),
  startedAt: time,
  durationMs: milliseconds,
  /** Spans that are stored and not listed. */
  omittedSpans: count,
  /** Spans whose parent has not come, or was not sent. */
  missingParents: count,
  spans: z
    .array(
      z.object({
        spanId: z.string(),
        parentSpanId: z.string().nullable(),
        service: z.string(),
        environment: z.string(),
        version: z.string().nullable(),
        name: z.string(),
        kind,
        offsetMs: milliseconds,
        durationMs: milliseconds,
        status: z.enum(["error"]).nullable(),
        attrs: attributes,
      }),
    )
    .max(BACKEND_LIMITS.shownSpans),
});
export type BackendTrace = z.infer<typeof backendTraceSchema>;

export const backendOperationsSchema = z.object({
  ...period,
  omittedOperations: count,
  operations: z
    .array(
      z.object({
        service: z.string(),
        environment: z.string(),
        operation: z.string(),
        kind,
        /** Spans that arrived. With sampling, not all that happened. */
        received: count,
        errors: count,
        /** All that happened, as an estimate from the rates that came with the spans. Null when some came without one. */
        estimated: z.number().min(0).nullable(),
        /** `none` when the rates say that every span was kept, and `unknown` when some span came without its rate. */
        sampling: z.enum(["none", "sampled", "unknown"]),
        p50: milliseconds,
        p95: milliseconds,
        p99: milliseconds,
      }),
    )
    .max(BACKEND_LIMITS.shownOperations),
});
export type BackendOperations = z.infer<typeof backendOperationsSchema>;

const text = z.string().min(1).max(200);
/** Filters of the lists, as query parameters. Times are Unix milliseconds. */
export const backendQuerySchema = z.strictObject({
  environment: text.optional(),
  service: text.optional(),
  operation: text.optional(),
  minMs: z.coerce.number().min(0).max(86_400_000).optional(),
  errors: z.literal("1").optional(),
  sort: z.enum(["recent", "slow"]).default("recent"),
  from: z.coerce.number().int().min(0).optional(),
  to: z.coerce.number().int().min(0).optional(),
});
export type BackendQuery = z.infer<typeof backendQuerySchema>;
