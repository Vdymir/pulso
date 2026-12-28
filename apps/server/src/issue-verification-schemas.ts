// Whether a fix worked, as the API answers it (protocol/issue-verification.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { id, text, time, trustSchema } from "./issue-diagnostic-schemas.ts";
import { fixIdSchema } from "./issue-fix-schemas.ts";
import { identifier } from "./registry-schemas.ts";

export const MAX_FLOWS = 10;
export const MAX_DISMISSED = 100;
/** Successors, incidents and rows of code in one answer. */
export const MAX_LISTED = 20;

/** From nothing to say to the strongest one. `regressed` only follows `verified`. */
export const STATES = ["not_observed", "insufficient", "improved", "persists", "verified", "regressed"] as const;
export type State = (typeof STATES)[number];

/** Why there is no conclusion. The first four belong to `not_observed`. */
export const REASONS = [
  "no_deployment", // Nothing with the fix is known on the platform.
  "cannot_join", // What is registered names no version, build, update, release or deployment that telemetry carries.
  "not_seen", // It is registered, and nobody was seen running it.
  "affected_commit", // The only thing declared was built from the affected commit.
  "no_baseline", // The issue was not seen in the days before.
  "baseline_expired", // Retention removed the days before.
  "few_people", // Too few people on one of the sides.
  "too_soon", // The first check has not come yet.
  "short_window", // Too few hours with the fix in use.
  "little_exposure", // Even without any error, chance could explain it.
  "unclear", // It happens less than before, and chance could explain it.
  "period_over", // The checks ended without an answer.
] as const;
export type Reason = (typeof REASONS)[number];

/** Why an improvement is not `verified`. */
export const BLOCKERS = [
  "still_happens", // There are errors in code with the fix.
  "declared_only", // Only somebody's word links that code to the fix.
  "general_exposure", // Nobody knows who reached the flow, only who used the app.
  "possible_successors", // New issues look like this one.
  "unknown_errors", // It happened in code that may have the fix.
  "low_coverage", // Too many records do not say what they ran.
  "also_better_without_fix", // It fell as much in code without the fix.
  "external_incident", // Somebody wrote down an incident in those days.
] as const;
export type Blocker = (typeof BLOCKERS)[number];

/** Why the flow is not measured. */
export const FLOW_PROBLEMS = [
  "errors_without_person", // The reports do not say whose they are, as crashes that the system reports later.
  "few_errors", // Too few people with steps before the error to tell what they have in common.
  "nothing_in_common", // No screen or event came before nearly all of them.
  "misses_errors", // The chosen flow did not come before nearly all of them.
] as const;

export const flowSchema = z.strictObject({
  kind: z.enum(["screen", "event", "operation"]),
  name: z.string().trim().min(1).max(120),
});
export type Flow = z.infer<typeof flowSchema>;

export const issueFixReviewSchema = z
  .strictObject({
    /** The revision of the review that the caller read. 0 when there was none. */
    revision: z.int().min(0),
    /** The flow of each platform, in place of the one that Pulso finds. Replaces the whole list. */
    flows: z
      .array(z.strictObject({ platform: identifier, ...flowSchema.shape }))
      .max(MAX_FLOWS)
      .refine((list) => new Set(list.map((x) => x.platform)).size === list.length, "One flow per platform")
      .optional(),
    /** The issues that somebody checked and are not this one. Replaces the whole list. */
    dismissed: z.array(z.string().min(1).max(100)).max(MAX_DISMISSED).optional(),
  })
  .refine((body) => body.flows !== undefined || body.dismissed !== undefined, "Send flows, dismissed or both");
export type ReviewInput = z.infer<typeof issueFixReviewSchema>;

const count = z.int().min(0);
const interval = z.object({ value: z.number(), low: z.number(), high: z.number() });

/** People in some code during some days. A day of use is one person on one UTC day. */
const groupSchema = z.object({
  from: time,
  to: time,
  people: count,
  /** Days of use that reached the flow, or any day of use when the exposure is general. */
  days: count,
  /** The ones with the error. */
  errorDays: count,
  /** Errors per day of use, wide enough for all the checks. */
  rate: interval.nullable(),
});
export type Group = z.infer<typeof groupSchema>;

const codeSchema = z.object({
  /** `fix` and `declared` have it, `before` was in use earlier, `later` came after and nobody said, `unknown` does not say. */
  kind: z.enum(["fix", "declared", "before", "later", "unknown"]),
  appVersion: text(80).nullable(),
  buildNumber: text(80).nullable(),
  updateId: text(80).nullable(),
  releaseId: text(80).nullable(),
  deploymentId: text(80).nullable(),
  sessions: count,
  /** Errors of the issue since the fix was first seen. */
  errors: count,
  lastError: time.nullable(),
});
export type CodeRow = z.infer<typeof codeSchema>;

const platformSchema = z.object({
  platform: text(80),
  state: z.enum(STATES),
  /** What links the code to the fix. `declared` is only somebody's word, and is never `verified`. */
  basis: z.enum(["commit", "declared"]).nullable(),
  reasons: z.array(z.enum(REASONS)),
  blockers: z.array(z.enum(BLOCKERS)),
  /** When code with the fix was first seen, and how many errors of the issue it had until now. */
  firstSeen: time.nullable(),
  errorsWithFix: count,
  /** The moment of the check that verified it, and the first error after that. */
  verifiedAt: time.nullable(),
  regressedAt: time.nullable(),
  plan: z
    .object({ startedAt: time, check: count, checks: count, readUntil: time, nextAt: time.nullable(), over: z.boolean() })
    .nullable(),
  exposure: z.enum(["flow", "general"]).nullable(),
  flow: z
    .object({
      ...flowSchema.shape,
      source: z.enum(["found", "chosen"]),
      /** Share of the earlier errors that came on a day of use that reached it. */
      precedes: z.number().nullable(),
    })
    .nullable(),
  flowProblem: z.enum(FLOW_PROBLEMS).nullable(),
  before: groupSchema.nullable(),
  withFix: groupSchema.nullable(),
  /** The code of before, in the same days as the fix. */
  meanwhile: groupSchema.nullable(),
  /** The errors that the days of use with the fix would have had at the earlier rate. */
  expected: interval.nullable(),
  /** `withFix` minus `before`. */
  difference: interval.nullable(),
  /** The days of use with the fix that it takes to conclude, if there are no more errors. */
  neededDays: count.nullable(),
  incidents: z.array(z.object({ title: text(200), startedAt: time, endedAt: time.nullable() })).max(MAX_LISTED),
  code: z.array(codeSchema).max(MAX_LISTED),
});
export type PlatformVerdict = z.infer<typeof platformSchema>;

const successorSchema = z.object({
  issueId: id,
  type: text(200),
  message: text(500),
  culprit: text(200).nullable(),
  /** What it has in common with the issue. */
  matches: z.array(z.enum(["type", "message", "location"])).min(1),
  platforms: z.array(text(80)),
  firstSeen: time,
  /** In code with the fix. */
  errors: count,
  dismissed: z.boolean(),
});
export type Successor = z.infer<typeof successorSchema>;

export const issueFixVerificationSchema = z.object({
  issueId: id,
  fixId: fixIdSchema,
  generatedAt: time,
  trust: trustSchema,
  confidence: z.number(),
  settings: z.object({
    evaluationDays: count,
    minUsers: count,
    minHours: count,
    minCoverage: z.number(),
  }),
  /** What people corrected. */
  review: z.object({
    revision: count,
    flows: z.array(z.object({ platform: text(80), ...flowSchema.shape })),
    dismissed: z.array(id),
  }),
  platforms: z.array(platformSchema),
  /** New issues that may be this one with another name. Nothing joins them. */
  successors: z.array(successorSchema).max(MAX_LISTED),
  /** How many of them are not dismissed, also the ones that are not listed. */
  pendingSuccessors: count,
  /** Errors of the issue that do not say their platform. They are in no verdict. */
  errorsWithoutPlatform: count,
});
export type IssueFixVerification = z.infer<typeof issueFixVerificationSchema>;
