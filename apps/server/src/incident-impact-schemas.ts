// What the impact of a service incident on the apps looks like (protocol/incident-impact.md). protocol/generate.mjs
// derives the JSON Schema.
import { z } from "zod";
import { joinSource, serviceTelemetryInputSchema } from "./service-telemetry-schemas.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const IMPACT_LIMITS = {
  /** Only the first hours of an outage are measured. */
  outageMs: 24 * HOUR,
  /** An open incident is measured up to the last of these moments, so that looking all the time finds nothing extra. */
  checkpointsMs: [5, 15, 30, 60, 120, 240, 480, 960, 1_440].map((m) => m * MINUTE),
  /** Days before that are looked at, the most that are used, and the fewest that say something. */
  candidateDays: 28,
  maxDays: 14,
  minDays: 5,
  /** People in the outage, days of use of people before it, and people of a day so that its rate counts. */
  minPeople: 30,
  minUsual: 100,
  minDayPeople: 20,
  /** Smallest change that counts, as a share of people. */
  minChange: 0.02,
  /** To say that nothing rose, a rise this large must be ruled out. */
  ruledOut: 0.05,
  /** Fewest people behind an issue or a rise. */
  minAffected: 5,
  /** Rows of each kind that are read for each day. */
  rows: 40_000,
  /** Late telemetry may still change the answer for this long after the outage. */
  settleMs: 24 * HOUR,
  issues: 10,
  platforms: 4,
  versions: 6,
  related: 5,
  /** Failed requests that are looked for in the spans of the backends. */
  reach: 2_000,
} as const;

const time = z.int().min(0);
const count = z.int().min(0);
const share = z.number().min(0).max(1);
const span = z.object({ from: time, to: time });

/** From the weakest to the strongest, after the two that show nothing. None of them says what caused what. */
export const LEVELS = [
  /** There is not enough to say anything. `limits` says why. It does not mean that nobody was affected. */
  "not_measured",
  /** There was enough to see a rise of 5 points, and there was none. */
  "no_rise",
  /** Something got worse in the apps at the same time, and nothing ties it to the service. */
  "same_time",
  /** Requests to the service failed more, or were slower. */
  "service_requests",
  /** The same, clearly more than the other requests, and with nothing in `against` that `blocks`. */
  "service_only",
] as const;
export const levelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof levelSchema>;

export const AGAINST = [
  "began_before", // What rose was already high before the last check that went well.
  "goes_on_after", // It was still high after the recovery.
  "other_requests_too", // Requests to other places also got worse, or not clearly less.
  "release", // A release, an update or a new version came at the same time.
  "external_incident", // People wrote down an external incident at the same time.
  "shared_host", // Another service answers at the same host.
  "service_requests_steady", // Requests to the service did not get clearly worse.
  "other_service_down", // Another service of the environment was down too.
] as const;
export type Against = (typeof AGAINST)[number];

export const LIMITS_OF_EVIDENCE = [
  "too_soon", // The outage has lasted less than five minutes.
  "no_join", // Nothing says which requests go to the service.
  "no_requests", // It is said, and the apps sent none of those requests at those hours.
  "no_control", // Too few requests to other places to compare with.
  "no_flows", // No flow was chosen for the service.
  "few_people",
  "few_days",
  "wide_range", // Usual days differ too much, or people are too few, to rule out a rise of 5 points.
  "telemetry_stopped", // Nobody sent anything, when people usually do.
  "fewer_people", // Less than half of the usual people. The others may be the ones affected.
  "still_arriving",
  "environment_unknown", // The apps do not say their environment, so all of it is used.
  "environment_missing", // They do, and none sent this one.
  "not_observed", // Pulso did not look for a while. That time is left out.
  "first_hours", // The outage is longer than what is measured.
  "many_rows", // Only the first part is measured, because there is too much.
  "imprecise_times",
  "other_releases_before", // The days before ran mostly other versions.
  "unwatched_days", // Some days were before the monitor, so nobody knows whether the service was down.
  "in_maintenance",
] as const;
export type Limit = (typeof LIMITS_OF_EVIDENCE)[number];

const MEASURES = ["service_failures", "service_slow", "other_failures", "other_slow", "errors", "crashes", "flow"] as const;
export type MeasureName = (typeof MEASURES)[number];
const resultSchema = z.enum(["worse", "no_clear_change", "insufficient"]);
export type Result = z.infer<typeof resultSchema>;

const outageShare = z.object({ people: count, affected: count, share, low: share, high: share });
/** `people` are days of use: one person on one day. */
const usualShare = outageShare.extend({ days: count, lowestDay: share, highestDay: share });
const comparedShape = {
  outage: outageShare.nullable(),
  usual: usualShare.nullable(),
  /** The outage minus the usual, as shares of people. */
  difference: z.object({ value: z.number(), low: z.number(), high: z.number() }).nullable(),
  result: resultSchema,
  reason: z.enum(["no_data", "few_people", "few_days"]).nullable(),
};
export type Compared = { [K in keyof typeof comparedShape]: z.infer<(typeof comparedShape)[K]> };

const measureSchema = z.object({
  measure: z.enum(MEASURES),
  /** Which flow, for `flow`. */
  flow: serviceTelemetryInputSchema.shape.flows.element.nullable(),
  /** `affected` counts who had the problem or, in a flow, who completed it. */
  worseWhen: z.enum(["higher", "lower"]),
  ...comparedShape,
  /** Whether a change of 5 points for the worse can be ruled out, read alone with 95 % confidence. */
  ruledOut: z.boolean(),
  /** The same comparison just before the outage and after the recovery. */
  before: resultSchema,
  after: resultSchema,
});
export type Measure = z.infer<typeof measureSchema>;

const percentiles = z.object({ requests: count, p50: z.number().nullable(), p95: z.number().nullable() });
const range = z.object({ low: count, median: count, high: count });
const incidentRef = z.object({
  id: z.string(),
  service: z.string(),
  monitor: z.string(),
  startedAt: time,
  endedAt: time.nullable(),
});

/** What GET /api/apps/:appId/service-incidents/:id/impact answers. */
export const incidentImpactSchema = z.object({
  incident: incidentRef.extend({ environment: z.string() }),
  computedAt: time,
  /** Until when late telemetry may well change it. */
  settlesAt: time,
  window: z.object({
    /** The parts of the outage that are measured. */
    outage: z.array(span),
    before: span.nullable(),
    after: span.nullable(),
  }),
  /** The same hours of the days before, the newest first. */
  days: z.array(
    z.object({
      from: time,
      to: time,
      used: z.boolean(),
      /** Why it was left out. */
      reason: z.enum(["incident", "maintenance", "external_incident", "no_data", "other_release", "not_needed"]).nullable(),
    }),
  ),
  join: z.object({
    source: joinSource,
    requests: serviceTelemetryInputSchema.shape.requests,
    sharedWith: z.array(z.string()),
  }),
  evidence: z.object({
    level: levelSchema,
    supports: z.array(z.enum([...MEASURES, "other_requests_steady"])),
    /** `blocks` keeps it from the strongest level. */
    against: z.array(z.object({ code: z.enum(AGAINST), blocks: z.boolean() })),
    limits: z.array(z.enum(LIMITS_OF_EVIDENCE)),
  }),
  /** People with a session, in the outage and in the same hours of the days that are used. */
  activity: z.object({
    state: z.enum(["usual", "fewer", "stopped", "unknown"]),
    people: count,
    usual: range.nullable(),
  }),
  measures: z.array(measureSchema),
  /** Requests to the service that did not fail, in milliseconds. */
  latency: z.object({ outage: percentiles, usual: percentiles }).nullable(),
  /** Issues that reached more people than usual. */
  issues: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      message: z.string(),
      /** Seen for the first time during the outage. */
      isNew: z.boolean(),
      people: count,
      share,
      usualShare: share,
    }),
  ),
  segments: z.object({
    measure: z.enum(["service_failures", "errors"]),
    rows: z.array(z.object({ platform: z.string(), version: z.string().nullable(), ...comparedShape })),
    /** Left out because they have few people, or there are too many. */
    omitted: count,
  }),
  /**
   * The failed requests to the service during the outage, by what the backends sent about them. It adds up to `failed`
   * and changes no level. Null when no backend sends spans to the app, or they may have expired.
   */
  reach: z
    .object({
      failed: count,
      /** A span of some backend came under the request. */
      reached: count,
      /** The request carried a `traceparent` and nothing came, which does not say that it did not arrive. */
      notReceived: count,
      noContext: count,
      /** Nothing came, and the SDK does not say whether it carried one. */
      unknown: count,
      notChecked: count,
    })
    .nullable(),
  /** Traces of the apps with a failed request to the service. */
  traces: z.array(z.object({ traceId: z.string(), at: time })),
  releases: z.array(
    z.object({
      kind: z.enum(["deployment", "update", "version"]),
      name: z.string(),
      platform: z.string().nullable(),
      at: time.nullable(),
    }),
  ),
  externalIncidents: z.array(z.object({ id: z.string(), title: z.string() })),
  otherIncidents: z.array(incidentRef),
  /** People who paid, of the production of the store, which is not an environment of the app. It decides nothing. */
  purchases: z.object({ buyers: count, usual: range }).nullable(),
});
export type IncidentImpact = z.infer<typeof incidentImpactSchema>;

/** What GET /api/apps/:appId/issues/:issueId/service-incidents answers. */
export const issueServiceIncidentsSchema = z.object({
  days: count,
  /** Occurrences of the issue in those days. */
  occurrences: count,
  /** Only the ones with some occurrence while they lasted, the newest first. It is a coincidence in time. */
  incidents: z.array(incidentRef.extend({ environment: z.string(), occurrences: count })),
  /** Part of those days that the listed incidents lasted. Chance alone puts that part of the occurrences in them. */
  timeShare: share,
});
export type IssueServiceIncidents = z.infer<typeof issueServiceIncidentsSchema>;
