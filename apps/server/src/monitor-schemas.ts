// Validators of services and monitors (protocol/monitors.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { certificateSchema } from "./monitor-history-schemas.ts";
import { INCONCLUSIVE, reasonSchema } from "./monitor-reasons.ts";
import { identifier } from "./registry-schemas.ts";

export const MONITOR_LIMITS = {
  servicesPerApp: 50,
  monitorsPerApp: 50,
  minIntervalSeconds: 60,
  maxIntervalSeconds: 86_400,
  maxTimeoutMs: 30_000,
  /** Requests per minute of the whole server, redirects included. */
  requestsPerMinute: 300,
  /** Checks at the same time, in the whole server and for one app. */
  concurrentChecks: 20,
  concurrentChecksPerApp: 5,
  /** Between two checks of a monitor, whoever asks. */
  minGapSeconds: 15,
  manualChecksPerMinute: 10,
  /** Recent results that each monitor keeps. */
  results: 20,
} as const;

/** The name is the `service.name` of OpenTelemetry (protocol/deployment-context.md), so telemetry can be joined to it. */
export const serviceSchema = z.strictObject({ name: identifier, environment: identifier });
export type ServiceInput = z.infer<typeof serviceSchema>;

/** Without user, query or fragment: a URL is shown to everyone who can read the app, so it must not hold a credential. */
const monitorUrlSchema = z
  .string()
  .max(500)
  .regex(/^https?:\/\/[^\s@?#\\]+$/, "Expected an http or https URL without user, query or fragment")
  .refine((value) => URL.canParse(value), "Expected a valid URL");

const statusRange = z
  .string()
  .regex(/^[2-5]\d\d(?:-[2-5]\d\d)?$/, "Expected a status such as 200, or a range such as 200-299")
  .refine((value) => {
    const [from = "", to = from] = value.split("-");
    return from <= to;
  }, "The range is backwards");

export const monitorSchema = z
  .strictObject({
    name: identifier,
    url: monitorUrlSchema,
    method: z.enum(["GET", "HEAD"]).default("GET"),
    intervalSeconds: z.int().min(MONITOR_LIMITS.minIntervalSeconds).max(MONITOR_LIMITS.maxIntervalSeconds).default(60),
    timeoutMs: z.int().min(1_000).max(MONITOR_LIMITS.maxTimeoutMs).default(10_000),
    expectedStatus: z.array(statusRange).min(1).max(10).default(["200-299"]),
    /** Text that the start of the body must contain, as it is written. */
    expectedText: z.string().min(1).max(200).nullable().default(null),
    /** Redirects to follow. With 0, the redirect itself is the answer. */
    maxRedirects: z.int().min(0).max(3).default(0),
    /** Results in a row that it takes to call it down, or up. */
    failAfter: z.int().min(2).max(10).default(3),
    recoverAfter: z.int().min(2).max(10).default(2),
    paused: z.boolean().default(false),
  })
  .refine((m) => m.method === "GET" || m.expectedText === null, {
    path: ["expectedText"],
    message: "A HEAD request has no body to look at",
  });
export type MonitorInput = z.infer<typeof monitorSchema>;

export { type CheckReason, isInconclusive } from "./monitor-reasons.ts";

export const isExpectedStatus = (ranges: readonly string[], status: number) =>
  ranges.some((value) => {
    const [from = "", to = from] = value.split("-");
    return status >= Number(from) && status <= Number(to);
  });

const time = z.int().min(0);
const count = z.int().min(0);
const id = z.string().min(1).max(100);

const resultSchema = z.object({
  at: time,
  outcome: z.enum(["ok", "failed", "inconclusive"]),
  /** Null when it went well. */
  reason: reasonSchema.nullable(),
  /** The status of the answer, when there was one. */
  status: z.int().min(100).max(999).nullable(),
  /** From the DNS lookup to the verdict. Null when nothing was requested. */
  durationMs: count.nullable(),
});
export type CheckResult = z.infer<typeof resultSchema>;

const monitorViewSchema = z.object({
  id,
  ...monitorSchema.shape,
  state: z.enum(["up", "down", "unknown", "paused"]),
  /** Why it is unknown. Null in the other states. */
  unknownReason: z.enum(["never_checked", "confirming", "stale", "monitoring_off", ...INCONCLUSIVE]).nullable(),
  /** When it became up or down. */
  since: time.nullable(),
  /** Results in a row that say the same. */
  successes: count,
  failures: count,
  checkedAt: time.nullable(),
  nextCheckAt: time.nullable(),
  lastResult: resultSchema.nullable(),
  /** The last certificate that a check saw. Null when none did, as over plain HTTP. */
  certificate: certificateSchema.nullable(),
  /** The incident that goes on, if there is one (protocol/service-incidents.md). */
  incident: z.object({ id, startedAt: time, acknowledged: z.boolean() }).nullable(),
  /** When the maintenance that goes on ends. Null without one. */
  maintenanceUntil: time.nullable(),
  createdAt: time,
  updatedAt: time,
});
export type MonitorView = z.infer<typeof monitorViewSchema>;

const serviceShape = { id, ...serviceSchema.shape, createdAt: time, updatedAt: time };

/** What GET /api/apps/:appId/services answers. */
export const servicesSchema = z.object({
  monitoring: z.object({
    /** False when whoever runs the server turned monitoring off. */
    enabled: z.boolean(),
    limits: z.object({ services: count, monitors: count, minIntervalSeconds: count, maxTimeoutMs: count }),
  }),
  services: z.array(z.object({ ...serviceShape, monitors: z.array(monitorViewSchema) })),
});

/** What GET /api/apps/:appId/monitors/:id answers, with the newest result first. */
export const monitorStatusSchema = z.object({
  service: z.object(serviceShape),
  monitor: monitorViewSchema,
  results: z.array(resultSchema).max(MONITOR_LIMITS.results),
});
