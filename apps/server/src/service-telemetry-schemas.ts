// Validators of what joins a service to the telemetry of the apps (protocol/incident-impact.md). protocol/generate.mjs
// derives the JSON Schemas.
import { z } from "zod";

export const TELEMETRY_LIMITS = {
  requests: 10,
  flows: 3,
  withinMinutes: 1_440,
  /** Hosts that the apps called lately, to choose from. */
  seenHosts: 20,
  seenDays: 7,
  seenRows: 20_000,
} as const;

const count = z.int().min(0);
/** `api.example.com`, `10.0.0.4:8080` or `[::1]:8080`, as `http.request` keeps it. Default ports say nothing. */
const host = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?\.?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/, "Expected a host such as api.example.com");
const path = z
  .string()
  .trim()
  .max(200)
  .regex(/^\/[^\s?#\p{Cc}\p{Bidi_Control}]*$/u, "Expected a path such as /checkout, without a query");

/** The requests of the apps that go to a service. A null `host` is a request to the origin of the web page itself. */
const requestSchema = z
  .strictObject({
    host: host.nullable(),
    /** This path and what is under it, with identifiers as `:id`. Null is every path of the host. */
    path: path.nullable().default(null),
  })
  .refine((r) => r.host !== null || (r.path !== null && r.path !== "/"), {
    path: ["path"],
    message: "Without a host, a path is needed",
  });
export type ServiceRequest = z.output<typeof requestSchema>;

const stepSchema = z.strictObject({
  kind: z.enum(["track", "screen"]).default("track"),
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\p{Cc}\p{Bidi_Control}]*$/u, "Control characters are not allowed"),
});
/** What people do through the service: of those who did `from`, how many did `to` soon after. */
const flowSchema = z.strictObject({
  from: stepSchema,
  to: stepSchema,
  withinMinutes: z.int().min(1).max(TELEMETRY_LIMITS.withinMinutes).default(60),
});
export type ServiceFlow = z.output<typeof flowSchema>;

const settings = {
  requests: z.array(requestSchema).max(TELEMETRY_LIMITS.requests),
  flows: z.array(flowSchema).max(TELEMETRY_LIMITS.flows),
};
/** `revision` is the one that was read, 0 before the first time, so that no change is lost. */
export const serviceTelemetryInputSchema = z.strictObject({ ...settings, revision: count });
export type ServiceTelemetryInput = z.output<typeof serviceTelemetryInputSchema>;

export const joinSource = z.enum(["configured", "monitors", "none"]);
/** What GET /api/apps/:appId/services/:id/telemetry answers. */
export const serviceTelemetrySchema = z.object({
  service: z.object({ id: z.string(), name: z.string(), environment: z.string() }),
  ...settings,
  revision: count,
  updatedAt: count.nullable(),
  /** What is used: what people chose or, without any, the hosts of the monitors. */
  used: z.object({ source: joinSource, requests: z.array(requestSchema) }),
  /** Other services of the environment that also have one of those hosts. Requests cannot tell them apart. */
  sharedWith: z.array(z.string()),
  /** The hosts in the newest requests of the last days in that environment, or in none. A null host has no name. */
  seen: z.array(z.object({ host: z.string().nullable(), requests: count })).max(TELEMETRY_LIMITS.seenHosts),
});
export type ServiceTelemetry = z.infer<typeof serviceTelemetrySchema>;
