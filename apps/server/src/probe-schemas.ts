// What a probe sends and what the routes about probes take and answer (protocol/probes.md).
import { z } from "zod";
import { DAY } from "./util.ts";

export const PROBE_LIMITS = {
  /** In the whole server. */
  probes: 20,
  /** That are kept of each probe. */
  outages: 200,
  /** That each probe shows. */
  shownOutages: 20,
  outagesPerReport: 10,
  /** Between two reports of the same probe. */
  minGapMs: 5_000,
  reportBytes: 8_192,
  /** Nothing older is taken. */
  maxAgoMs: 400 * DAY,
  /** Longest pause that a probe can have. */
  pauseMs: 14 * DAY,
  /** A probe is silent after missing this many reports, and never sooner than the minimum. */
  missedReports: 3,
  minSilenceMs: 15 * 60_000,
} as const;

/** Why the probe could not use this server. packages/cli/probe-check.js has the same list. */
export const PROBE_REASONS = [
  "timeout",
  "connection",
  "dns",
  "tls",
  "http_error",
  "redirect",
  "not_pulso",
  "database",
  "background",
] as const;
const kind = z.enum(["down", "stalled"]);
const reason = z.enum(PROBE_REASONS);
const ago = z.int().min(0).max(PROBE_LIMITS.maxAgoMs);

export const probeReportSchema = z.object({
  version: z.literal(1),
  /** By the clock of the probe. Only used to say how far it is from the one of the server. */
  sentAt: z.int().min(0).max(8_640_000_000_000_000),
  /** When to expect the next report. */
  everySeconds: z
    .int()
    .min(60)
    .max((7 * DAY) / 1000),
  state: z.enum(["ok", "stalled"]),
  pausedForSeconds: z
    .int()
    .min(0)
    .max(PROBE_LIMITS.pauseMs / 1000)
    .nullable(),
  /** Outages that already ended, with their times before `sentAt`. */
  outages: z
    .array(
      z.object({
        id: z.uuid(),
        kind,
        reason,
        startedAgoMs: ago,
        lastFailureAgoMs: ago,
        endedAgoMs: ago,
        /** Of that time, how much it did answer. */
        upMs: ago,
      }),
    )
    .max(PROBE_LIMITS.outagesPerReport),
});
export type ProbeReport = z.infer<typeof probeReportSchema>;

export const probeInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, "must not have line breaks or invisible characters"),
  /** Alert destinations that are told when the probe stops reporting. */
  destinations: z.array(z.string().min(1).max(40)).max(5).default([]),
});
export type ProbeInput = z.infer<typeof probeInputSchema>;

const time = z.int();
export const probeSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The first characters of its credential. */
  prefix: z.string(),
  destinations: z.array(z.string()),
  createdAt: time,
  createdBy: z.string().nullable(),
  /** `waiting` until its first report, and `silent` when the expected ones do not come. */
  state: z.enum(["waiting", "reporting", "silent"]),
  lastReportAt: time.nullable(),
  everySeconds: z.int().nullable(),
  /** The probe holds its messages until then. */
  pausedUntil: time.nullable(),
  /** How far ahead the clock of the probe is. */
  clockOffsetMs: z.int().nullable(),
  /** The newest first. */
  outages: z.array(
    z.object({
      id: z.string(),
      kind,
      reason,
      startedAt: time,
      lastFailureAt: time,
      endedAt: time,
      upMs: z.int(),
      receivedAt: time,
    }),
  ),
});
export type ProbeView = z.infer<typeof probeSchema>;
export const probesSchema = z.object({
  probes: z.array(probeSchema),
  /** The alert destinations that can be chosen. */
  destinations: z.array(z.object({ id: z.string(), name: z.string(), type: z.string() })),
});
