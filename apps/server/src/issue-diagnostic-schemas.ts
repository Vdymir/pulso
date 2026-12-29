// The diagnostic package of an issue (protocol/issue-diagnostic.md). It is what leaves Pulso, so a field that is not
// here is never exported.
import { z } from "zod";

export const DIAGNOSTIC_FORMAT = "pulso.issue-diagnostic";
/** Grows when a field is removed or changes meaning. New fields keep it. */
export const DIAGNOSTIC_VERSION = 1;

/** The most a package can weigh, as UTF-8 JSON. */
export const DIAGNOSTIC_MAX_BYTES = 128 * 1024;
/** The least that a reader can ask for: under this, what is never cut may not fit. */
export const DIAGNOSTIC_MIN_BYTES = 48 * 1024;
/** Copies are outside Pulso, which cannot erase them, so each one says when to do it. */
export const DIAGNOSTIC_KEEP_DAYS = 30;

export const text = (max: number) => z.string().max(max);
export const id = text(100);
export const time = z.number().int();
export const count = z.number().int().min(0);
export const context = text(80).nullable();

const httpSchema = z.object({
  method: text(16).nullable(),
  host: text(200).nullable(),
  /** Without query or fragment, and with identifiers replaced by `:id`. */
  path: text(200).nullable(),
  /** 0 when there was no answer. */
  status: z.number().int().min(0).max(999).nullable(),
});

/** The spans of backends right under a request. That none came does not say that the backend did nothing. */
const backendReachSchema = z.object({
  services: z.array(text(200)).max(20),
  /** The name of the longest one, and how long it took by the clock of the backend. */
  operation: text(120),
  durationMs: z.number().min(0),
  spans: count,
  error: z.boolean(),
});

export const scalar = z.union([text(200), z.number(), z.boolean()]);

export const occurrenceSchema = z.object({
  id,
  at: time,
  type: text(200),
  message: text(2000),
  fatal: z.boolean(),
  handled: z.boolean(),
  /** What caught it, such as `ErrorBoundary`. */
  mechanism: text(80).nullable(),
});

const stackSchema = z.object({
  text: text(16_000),
  /** What the frames were resolved with, or null when nothing applied. */
  resolvedWith: z.enum(["source_map", "r8", "dsym", "elf"]).nullable(),
  /** `raw`: the frames are as the device sent them. `reason` says why when a tool should have resolved them. */
  status: z.enum(["symbolicated", "partial", "raw"]),
  reason: z.enum(["missing_debug_files", "missing_build", "toolchain_unavailable", "failed"]).nullable(),
  /** Images without debug files, as `name build-id`. */
  missing: z.array(text(200)).max(20),
});

const sourceSchema = z.object({
  /**
   * `resolved`: everything registered about the IDs of the occurrence leads to one commit. `undeclared`: it has no ID
   * to look up. `unregistered`: CI never registered them. `ambiguous`: they lead to several commits. `conflict`: they
   * contradict each other or what is registered.
   */
  status: z.enum(["resolved", "undeclared", "unregistered", "ambiguous", "conflict"]),
  commitSha: text(64).nullable(),
  repository: text(300).nullable(),
  /** The registered release, null when several share the commit. */
  releaseId: context,
  /** The IDs of the occurrence that are registered. */
  matchedBy: z.array(z.enum(["deploymentId", "releaseId", "updateId"])),
});

/** Whether there could be records of the session of the occurrence, and there were. */
const availability = z.enum(["available", "no_session", "none_recorded"]);

const spanSchema = z.object({
  spanId: text(16),
  parentSpanId: text(16).nullable(),
  name: text(120),
  offsetMs: z.number(),
  durationMs: z.number(),
  status: z.enum(["ok", "error"]).nullable(),
  /** Only in `http.request` spans. */
  http: httpSchema.optional(),
});

export const issueSchema = z.object({
  id,
  fingerprint: id,
  type: text(200),
  status: z.enum(["open", "resolved", "ignored", "regressed"]),
});

/** What an occurrence says that it ran on. */
export const declaredSchema = z.object({
  platform: context,
  appVersion: context,
  buildNumber: context,
  runtimeVersion: context,
  updateId: context,
  channel: context,
  releaseId: context,
  deploymentId: context,
  environment: context,
});

export const trustSchema = z.object({ telemetry: z.literal("untrusted"), paths: z.array(text(200)), notice: text(500) });

/** What was recorded. Text in it was written by the app or by whoever has its public key. */
const factsSchema = z.object({
  issue: issueSchema,
  /** The one that was asked for, or else the latest one kept. The rest describes it. Null when none is left. */
  occurrence: occurrenceSchema.nullable(),
  stack: stackSchema.nullable(),
  breadcrumbs: z
    .array(
      z.object({
        /** Milliseconds between it and the error. */
        beforeMs: z.number(),
        category: text(40),
        message: text(300),
        data: z.record(z.string(), scalar).optional(),
      }),
    )
    .max(50),
  device: z.record(z.string(), scalar),
  release: declaredSchema.extend({ source: sourceSchema }),
  network: z.object({
    status: availability,
    requests: z
      .array(
        httpSchema.extend({
          startedBeforeMs: z.number(),
          durationMs: z.number(),
          traceId: text(32).nullable(),
          /** Whether the SDK gave the request a `traceparent`. Missing when it does not say. */
          propagated: z.boolean().optional(),
          /** What backends sent about it. Missing when none sends its spans to the app, and null when nothing came. */
          backend: backendReachSchema.nullable().optional(),
        }),
      )
      .max(20),
  }),
  traces: z.object({
    status: availability,
    items: z
      .array(
        z.object({
          traceId: text(32),
          startedBeforeMs: z.number(),
          durationMs: z.number(),
          /** The error happened while it was running. */
          runningAtError: z.boolean(),
          spanCount: count,
          spans: z.array(spanSchema).max(40),
        }),
      )
      .max(3),
  }),
  impact: z.object({
    /** Since the issue exists, also those that were already deleted. */
    totalEvents: count,
    totalFatal: count,
    /** The rest is over the occurrences that are still kept. */
    keptEvents: count,
    users: count,
    sessions: count,
    eventsWithoutUser: count,
    platforms: z.array(z.object({ value: context, events: count })).max(10),
    versions: z.array(z.object({ value: context, events: count })).max(10),
  }),
  history: z.object({
    firstSeen: time,
    lastSeen: time,
    firstRelease: context,
    lastRelease: context,
    days: z.number().int(),
    /** Only days with events, in UTC. */
    daily: z.array(z.object({ day: text(10), events: count, users: count })).max(90),
    releases: z
      .array(z.object({ appVersion: context, updateId: context, firstSeen: time, lastSeen: time, events: count, users: count }))
      .max(20),
  }),
});

const inferenceSchema = z.object({
  /** Open, so that a new kind does not break the readers that validate. */
  kind: text(60),
  value: text(300),
  /** JSON pointers (RFC 6901) to the facts it comes from. */
  basis: z.array(text(200)),
  /** Why it may be wrong. Written by Pulso. */
  caveat: text(300),
});

export const issueDiagnosticSchema = z.object({
  format: z.literal(DIAGNOSTIC_FORMAT),
  version: z.literal(DIAGNOSTIC_VERSION),
  generatedAt: time,
  app: z.object({ id }),
  trust: trustSchema,
  facts: factsSchema,
  inferences: z.array(inferenceSchema).max(10),
  /** Whether somebody made it happen again and showed how. Never deduced from telemetry. */
  reproduction: z.object({
    confirmed: z.boolean(),
    evidence: z.array(z.object({ at: time, summary: text(2000) })),
  }),
  handling: z.object({
    deleteAfter: time,
    /** What was left out on purpose, by kind. */
    omitted: z.object({ tags: count, extra: count, device: count, breadcrumbData: count }),
    maxBytes: z.number().int(),
    /** JSON pointers to what was cut to fit. */
    truncated: z.array(text(200)),
  }),
});

export type IssueDiagnostic = z.infer<typeof issueDiagnosticSchema>;
export type DiagnosticFacts = IssueDiagnostic["facts"];
export type DiagnosticHttp = z.infer<typeof httpSchema>;
