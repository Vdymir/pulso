// Validators of the history of a monitor (protocol/monitors.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { reasonSchema } from "./monitor-reasons.ts";

export const HISTORY_LIMITS = {
  /** Days that the server keeps unless PULSO_MONITOR_HISTORY_DAYS says otherwise, and what it may say. */
  days: 365,
  minDays: 7,
  maxDays: 1_095,
  /** Up to this many days are told hour by hour, and longer periods day by day. */
  hourlyDays: 7,
  /** Below these, a percentage would say more than what is known. */
  minChecks: 20,
  minCoverage: 0.1,
  /** The most that an answer lists, the newest ones. */
  changes: 100,
  targets: 50,
  /** Changes of each kind that a monitor keeps. */
  changesPerKind: 500,
} as const;

/** Why a certificate is not valid. */
export const certificateProblemSchema = z.enum(["expired", "not_yet_valid", "other_name", "self_signed", "untrusted", "other"]);
export type CertificateProblem = z.infer<typeof certificateProblemSchema>;

const time = z.int().min(0);
const count = z.int().min(0);

export const certificateSchema = z.object({
  valid: z.boolean(),
  problem: certificateProblemSchema.nullable(),
  /** Of the certificate, which says what it wants: a date may be before 1970. Null when Pulso could not read it. */
  validFrom: z.int().nullable(),
  validTo: z.int().nullable(),
  /** Whole days until it expires. Negative when it expired. */
  daysLeft: z.int().nullable(),
  /** Redirects followed to reach it: 0 for the host of the monitor. */
  redirects: count,
  checkedAt: time,
  /** When Pulso first saw this certificate. */
  since: time,
});
export type CertificateView = z.infer<typeof certificateSchema>;

const measured = {
  /** Time that checks say it was up or down, that Pulso looked and could not say, that it was paused, and the rest. */
  upMs: count,
  downMs: count,
  inconclusiveMs: count,
  pausedMs: count,
  unobservedMs: count,
  checks: z.object({ ok: count, failed: count, inconclusive: count }),
  /** Checks that were not ok, by reason. */
  reasons: z.partialRecord(reasonSchema, count),
  /** Milliseconds of the checks that were ok. */
  p50: count.nullable(),
  p95: count.nullable(),
};
const share = z.number().min(0).max(1);

const changeShape = { id: z.int().min(1), at: time };
export const monitorChangeSchema = z.discriminatedUnion("kind", [
  z.object({ ...changeShape, kind: z.literal("state"), from: z.string().max(20), to: z.string().max(20) }),
  z.object({ ...changeShape, kind: z.literal("target"), target: count, fields: z.array(z.string().max(40)).max(10) }),
  z.object({ ...changeShape, kind: z.literal("interval"), fromSeconds: count, toSeconds: count }),
  z.object({ ...changeShape, kind: z.enum(["paused", "resumed"]) }),
]);
export type MonitorChange = z.infer<typeof monitorChangeSchema>;

/** What GET /api/apps/:appId/monitors/:id/history answers. */
export const monitorHistorySchema = z.object({
  monitorId: z.string().min(1).max(100),
  /** What was asked for, within what the server keeps. */
  days: z.int().min(1).max(HISTORY_LIMITS.maxDays),
  /** Days that this server keeps. */
  keptDays: z.int().min(1).max(HISTORY_LIMITS.maxDays),
  /** What this answer covers: the part of those days in which the monitor asked for this target. */
  from: time,
  to: time,
  bucketHours: z.union([z.literal(1), z.literal(24)]),
  target: count,
  targets: z.array(z.object({ target: count, from: time, to: time })).max(HISTORY_LIMITS.targets),
  totals: z.object({
    ...measured,
    /** upMs / (upMs + downMs). Null when there is too little to say it. */
    availability: share.nullable(),
    availabilityMissing: z.enum(["few_checks", "low_coverage"]).nullable(),
    /** (upMs + downMs) / (to - from). */
    coverage: share.nullable(),
  }),
  /** Every hour or day of UTC, also those without checks. */
  buckets: z.array(z.object({ start: time, ...measured })).max(HISTORY_LIMITS.maxDays + 1),
  /** Newest first. */
  changes: z.array(monitorChangeSchema).max(HISTORY_LIMITS.changes),
  omittedChanges: count,
});
export type MonitorHistoryView = z.infer<typeof monitorHistorySchema>;
