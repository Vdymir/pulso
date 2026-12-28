// What a release comparison asks for (protocol/release-comparison.md). protocol/generate.mjs derives the JSON Schema.
import { z } from "zod";
import { IDENTIFIER } from "./execution-context.ts";
import { funnelStepSchema } from "./explore.ts";
import { isoDay } from "./metrics-base.ts";
import { DAY } from "./util.ts";

/** Longest window, in days. */
export const MAX_DAYS = 366;

export const identifier = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(IDENTIFIER, "Square brackets and control characters are not allowed");

/** The fields of `ctx` that can name a release, with their column. */
export const RELEASE_FIELDS = {
  appVersion: "app_version",
  buildNumber: "build_number",
  updateId: "update_id",
  releaseId: "release_id",
  deploymentId: "deployment_id",
} as const;
export type ReleaseField = keyof typeof RELEASE_FIELDS;

/** The fields of `ctx` that narrow both sides in the same way, beside the platform. */
export const SEGMENT_FIELDS = {
  environment: "environment",
  channel: "channel",
  runtimeVersion: "runtime_version",
} as const;
export type SegmentField = keyof typeof SEGMENT_FIELDS;

const fields = <K extends string>(names: Record<K, string>) =>
  Object.fromEntries(Object.keys(names).map((name) => [name, identifier.optional()])) as Record<
    K,
    z.ZodOptional<typeof identifier>
  >;

export const selectorSchema = z
  .strictObject(fields(RELEASE_FIELDS))
  .refine((s) => Object.values(s).some((value) => value !== undefined), "Name a version, build, update, release or deployment");
export type Selector = z.output<typeof selectorSchema>;

/** Update IDs are compared without case, because platforms do not agree on it. */
export const sameValue = (field: string, a: string, b: string) =>
  field === "updateId" ? a.toLowerCase() === b.toLowerCase() : a === b;

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const at = Date.parse(`${v}T00:00:00Z`);
    return Number.isFinite(at) && isoDay(at / DAY) === v;
  }, "Invalid date");
/** Whole UTC days, both included. */
const daysSchema = z
  .strictObject({ from: isoDate, to: isoDate })
  .refine((r) => r.from <= r.to, "The start must not be after the end")
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / DAY < MAX_DAYS, `Use at most ${MAX_DAYS} days`);
export type Days = z.output<typeof daysSchema>;

const windowSchema = z.discriminatedUnion("mode", [
  /** Both sides over the part of the period in which both were seen. */
  z.strictObject({
    mode: z.literal("concurrent"),
    /** The last days, today included. `range` replaces it. */
    days: z.number().int().min(1).max(MAX_DAYS).default(30),
    range: daysSchema.optional(),
  }),
  /** Each side over its own days. */
  z.strictObject({ mode: z.literal("historical"), baseline: daysSchema, candidate: daysSchema }),
]);

export const segmentSchema = z
  .strictObject({
    ...fields(SEGMENT_FIELDS),
    /** Whether the first session of the user is inside the window. */
    users: z.enum(["all", "new", "returning"]).default("all"),
  })
  .default({ users: "all" });

export const releaseComparisonSchema = z.strictObject({
  /** One platform, because the mix of platforms differs between releases and moves every figure. */
  platform: identifier,
  baseline: selectorSchema,
  candidate: selectorSchema.describe("Must differ from the baseline in a field that both name"),
  window: windowSchema.default({ mode: "concurrent", days: 30 }),
  segment: segmentSchema,
  /** How long after the start of each user conversion, activation and purchases still count. */
  followUpHours: z.number().int().min(1).max(720).default(24),
  /** The event that counts as a conversion, for every user. */
  conversion: funnelStepSchema.optional(),
  /** The event that counts as activation, for new users. */
  activation: funnelStepSchema.optional(),
  funnel: z
    .strictObject({ steps: z.array(funnelStepSchema).min(2).max(10), windowHours: z.number().int().min(1).max(2160).default(24) })
    .optional(),
});

/**
 * Without a field that both name with other values, one record could belong to both sides, as with a version against an
 * update of that same version.
 */
export const sidesApart = (input: { baseline: Selector; candidate: Selector }, ctx: z.RefinementCtx) => {
  const apart = (Object.keys(RELEASE_FIELDS) as ReleaseField[]).some((field) => {
    const [a, b] = [input.baseline[field], input.candidate[field]];
    return a !== undefined && b !== undefined && !sameValue(field, a, b);
  });
  if (!apart)
    ctx.addIssue({
      code: "custom",
      path: ["candidate"],
      message: "Both sides must name the same field with different values, or a record could belong to both",
    });
};
export const comparisonInput = releaseComparisonSchema.superRefine(sidesApart);
export type ComparisonInput = z.output<typeof comparisonInput>;
