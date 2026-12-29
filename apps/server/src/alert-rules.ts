// Alert rules, as the dashboard configures them and as they are stored.

import { z } from "zod";
import { parse } from "./db.ts";
import { identifier } from "./registry-schemas.ts";

export const ALERT_KINDS = ["new_issue", "regression", "crash_free", "metric", "release", "service"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_METRICS = ["events", "sessions", "active_users", "errors", "revenue"] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];
export const ALERT_CONDITIONS = ["above", "below", "drops", "rises"] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];
/** The recommendations that a release rule can notify about, from the calmest. */
export const ALERT_ACTIONS = ["investigate", "pause", "consider_rollback"] as const;
export type AlertAction = (typeof ALERT_ACTIONS)[number];
/** `drops` and `rises` are not evaluated when the earlier window holds less than this (events, users, USD…). */
export const DEFAULT_MIN_BASELINE = 20;
/** `drops` and `rises` compare a window with the same one this long before, so weekday and hour match. */
export const BASELINE_OFFSET_MS = 7 * 86_400_000;
export const comparesWindows = (condition: AlertCondition) => condition === "drops" || condition === "rises";

const ruleBase = {
  name: z.string().trim().min(1).max(80),
  destinations: z
    .array(z.string().max(40))
    .min(1)
    .max(5)
    .refine((ids) => new Set(ids).size === ids.length, "duplicate destination"),
  enabled: z.boolean().default(true),
};
export const ruleSchema = z.discriminatedUnion("kind", [
  z.object({ ...ruleBase, kind: z.literal("new_issue"), fatalOnly: z.boolean().default(false) }),
  z.object({ ...ruleBase, kind: z.literal("regression"), fatalOnly: z.boolean().default(false) }),
  z.object({
    ...ruleBase,
    kind: z.literal("crash_free"),
    /** Alert when crash-free sessions fall below this percentage. */
    threshold: z.number().min(50).max(100),
    windowHours: z.int().min(1).max(168).default(24),
    /** Below this many sessions in the window the rate is too noisy to alert on. */
    minSessions: z.int().min(1).max(1_000_000).default(100),
  }),
  z
    .object({
      ...ruleBase,
      kind: z.literal("metric"),
      metric: z.enum(ALERT_METRICS),
      /** Only tracked events with this name. */
      eventName: z.string().trim().min(1).max(200).optional(),
      condition: z.enum(ALERT_CONDITIONS),
      /** A value for `above` and `below`; a percentage for `drops` and `rises`. */
      threshold: z.number().min(-1e12).max(1e12),
      windowHours: z.int().min(1).max(168).default(24),
      minBaseline: z.number().min(1).max(1e12).optional(),
    })
    .superRefine((r, ctx) => {
      const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (r.eventName !== undefined && r.metric !== "events") issue("eventName", "only for the events metric");
      if (comparesWindows(r.condition)) {
        if (r.threshold <= 0 || r.threshold > (r.condition === "drops" ? 100 : 100_000))
          issue("threshold", "percentage out of range");
      } else if (r.threshold < 0 && r.metric !== "revenue") issue("threshold", "must not be negative");
    }),
  z.object({
    ...ruleBase,
    kind: z.literal("release"),
    /** The calmest recommendation that is worth a notification. */
    minAction: z.enum(ALERT_ACTIONS).default("investigate"),
  }),
  z.object({
    ...ruleBase,
    kind: z.literal("service"),
    /** Only the services of this environment. Null for all. */
    environment: identifier.nullable().default(null),
    /** Whether to insist, up to three times, while nobody acknowledges an incident. */
    reminders: z.boolean().default(true),
    /** Whether to warn about TLS certificates too. */
    certificates: z.boolean().default(true),
  }),
]);
export type RuleInput = z.infer<typeof ruleSchema>;

export type RuleRow = {
  id: string;
  app_id: string;
  name: string;
  kind: AlertKind;
  destinations: string;
  fatal_only: number;
  threshold: number | null;
  window_hours: number | null;
  min_sessions: number | null;
  enabled: number;
  state: "ok" | "firing";
  last_value: number | null;
  last_evaluated_at: number | null;
  last_fired_at: number | null;
  created_at: number;
  updated_at: number;
  metric: AlertMetric | null;
  event_name: string | null;
  condition: AlertCondition | null;
  min_baseline: number | null;
  min_action: AlertAction | null;
  service_settings: string | null;
};

export const serviceSettings = (r: Pick<RuleRow, "service_settings">) => ({
  environment: null as string | null,
  reminders: true,
  certificates: true,
  ...parse<{ environment: string | null; reminders: boolean; certificates: boolean }>(r.service_settings),
});

export const metricSettings = (r: RuleRow) => {
  const condition = r.condition ?? "above";
  return {
    metric: r.metric ?? "events",
    ...(r.event_name === null ? {} : { eventName: r.event_name }),
    condition,
    threshold: r.threshold ?? 0,
    windowHours: r.window_hours ?? 24,
    ...(comparesWindows(condition) ? { minBaseline: r.min_baseline ?? DEFAULT_MIN_BASELINE } : {}),
  };
};

export const ruleOf = (r: RuleRow) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  destinations: parse<string[]>(r.destinations) ?? [],
  enabled: r.enabled === 1,
  ...(r.kind === "crash_free"
    ? { threshold: r.threshold ?? 99, windowHours: r.window_hours ?? 24, minSessions: r.min_sessions ?? 100 }
    : r.kind === "metric"
      ? metricSettings(r)
      : r.kind === "release"
        ? { minAction: r.min_action ?? "investigate" }
        : r.kind === "service"
          ? serviceSettings(r)
          : { fatalOnly: r.fatal_only === 1 }),
  state: r.state,
  lastValue: r.last_value,
  lastEvaluatedAt: r.last_evaluated_at,
  lastFiredAt: r.last_fired_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export type AlertRule = ReturnType<typeof ruleOf>;
