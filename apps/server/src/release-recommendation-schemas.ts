// What release recommendations take (protocol/release-recommendation.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { funnelStepSchema } from "./explore.ts";
import { identifier, isoDate, segmentSchema, selectorSchema, sidesApart } from "./release-comparison-schemas.ts";
import { MIN_USERS } from "./release-comparison-stats.ts";

/** What the evidence of one metric may lead to, at most. */
export const LIMITS = ["investigate", "pause", "rollback"] as const;
export type Limit = (typeof LIMITS)[number];

export interface MetricSettings {
  enabled: boolean;
  /** The worsening that starts to matter. See `METRICS` for its unit. */
  margin: number;
  action: Limit;
  /** Whether `continue` needs proof that this metric is within its margin. */
  required: boolean;
}

const metric = (unit: string, margin: number, action: Limit, required = false) =>
  z
    .strictObject({
      enabled: z.boolean().default(true),
      margin: z
        .number()
        .min(0.0001)
        .max(unit === "points" ? 0.5 : 5)
        .default(margin)
        .describe(unit === "points" ? "Share of people, from 0 to 1" : "Fraction of the baseline's value"),
      action: z.enum(LIMITS).default(action),
      required: z.boolean().default(required),
    })
    .prefault({});

export const recommendationSettingsSchema = z.strictObject({
  /** How long after its start a release is evaluated. Its checks are planned from it, so changing it changes them all. */
  evaluationDays: z.int().min(1).max(30).default(14),
  /** Fewest people on each side for any conclusion. */
  minUsers: z.int().min(MIN_USERS).max(1_000_000).default(200),
  /** Shortest time with both releases in use before `continue`. */
  minHours: z.int().min(1).max(336).default(24),
  /** Smallest share of the records that must say what they ran. */
  minCoverage: z.number().min(0.5).max(1).default(0.9),
  /** Above this share of people who ran both, what they do only leads to `investigate`. */
  maxSharedUsers: z.number().min(0).max(1).default(0.5),
  /** How long after the start of each person conversion, activation and purchases still count. */
  followUpHours: z.int().min(1).max(168).default(24),
  /** Without an event, the metric is not measured. */
  conversion: funnelStepSchema.optional(),
  activation: funnelStepSchema.optional(),
  metrics: z
    .strictObject({
      crashes: metric("points", 0.005, "rollback", true),
      errors: metric("points", 0.03, "pause"),
      startup: metric("relative", 0.2, "pause"),
      screens: metric("relative", 0.3, "investigate"),
      http: metric("relative", 0.3, "investigate"),
      conversion: metric("relative", 0.1, "pause"),
      activation: metric("relative", 0.1, "pause"),
      purchases: metric("relative", 0.1, "pause"),
    })
    .prefault({}),
});
export type RecommendationSettings = z.output<typeof recommendationSettingsSchema>;
export type MetricName = keyof RecommendationSettings["metrics"];

export const releaseRecommendationSchema = z.strictObject({
  /** One platform, as in a comparison. */
  platform: identifier,
  baseline: selectorSchema,
  candidate: selectorSchema.describe("Must differ from the baseline in a field that both name"),
  /** The UTC day on which the candidate started. It can be left out for an OTA update that Pulso published. */
  since: isoDate.optional(),
  segment: segmentSchema,
});
export const recommendationInput = releaseRecommendationSchema.superRefine(sidesApart);
export type RecommendationInput = z.output<typeof recommendationInput>;

const moment = z.int().min(0).max(8_640_000_000_000_000);
export const externalIncidentSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(120),
    /** Unix milliseconds. */
    startedAt: moment,
    /** Left out, or null, while it goes on. */
    endedAt: moment.nullable().default(null),
    /** Left out, or null, when it reaches every platform. */
    platform: identifier.nullable().default(null),
  })
  .refine((x) => x.endedAt === null || x.endedAt >= x.startedAt, {
    path: ["endedAt"],
    message: "It must not be before the start",
  });
export type ExternalIncidentInput = z.output<typeof externalIncidentSchema>;
