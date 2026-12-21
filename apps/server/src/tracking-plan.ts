// Tracking plan comparison.
//
// Compares a tracking plan in the protocol/events.json format with the `track` events the app stored in a recent
// window, and reports what drifted: planned events that never arrived, events outside the plan, and props that are
// missing, unplanned or of another type. It only reads stored events and returns counts and names, never prop
// values, user or session identifiers, and it stores nothing. Work is bounded: at most MAX_PLAN_EVENTS events of
// MAX_PLAN_PROPS props each, at most MAX_DAYS days, one indexed count and the SAMPLE_SIZE most recent events per
// planned event, and short lists in the answer, whose limits are reported with it.
import { z } from "zod";
import { CAMPAIGN_EVENT, CAMPAIGN_FIELDS } from "./attribution.ts";
import { AUTOCAPTURE_EVENTS } from "./autocapture.ts";
import type { DB } from "./db.ts";
import { rangeOf } from "./metrics.ts";
import { nowMillis } from "./util.ts";

export const MAX_PLAN_EVENTS = 200;
export const MAX_PLAN_PROPS = 50;
export const MAX_DAYS = 90;
export const DEFAULT_DAYS = 30;
/** Props of each planned event are checked on at most this many of its most recent events in the window. */
export const SAMPLE_SIZE = 1_000;
/** At most this many unexpected events and unplanned props per event are listed; the rest are only counted. */
export const MAX_UNEXPECTED = 50;
export const MAX_EXTRA_PROPS = 20;
/** Request body limit in bytes: a full plan of short names fits comfortably. */
export const PLAN_CHECK_LIMIT = 256_000;

/**
 * Reserved `track` events that SDKs send on their own (campaign attribution and autocapture), with the props ingest
 * keeps for each. They are never reported as unexpected, but a plan may still list them to check their props. Their
 * catalog props are never reported as unplanned: the SDKs send them, not the app, and some use camelCase names such
 * as `fromBackground` that a plan cannot declare.
 */
export const RESERVED_TRACK_PROPS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CAMPAIGN_EVENT, new Set<string>(CAMPAIGN_FIELDS)],
  ...Object.entries(AUTOCAPTURE_EVENTS).map(([name, props]) => [name, new Set(Object.keys(props))] as const),
]);
export const RESERVED_TRACK_EVENTS: ReadonlySet<string> = new Set(RESERVED_TRACK_PROPS.keys());

export const PROP_TYPES = ["string", "number", "boolean"] as const;
export type PropType = (typeof PROP_TYPES)[number];

/** The identifier rule of protocol/generate-events.mjs, shared by event and prop names. */
const identifier = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,119}$/, "Use a lowercase letter, then lowercase letters, digits or underscores, up to 120");

/**
 * A tracking plan in the protocol/events.json format: event names mapped to their props and types. It accepts what
 * protocol/generate-events.mjs accepts, up to the size limits above. `meta` carries those limits into the JSON Schema
 * that protocol/generate.mjs derives from this validator.
 */
export const trackingPlanSchema = z
  .record(
    identifier,
    z
      .record(identifier, z.enum(PROP_TYPES))
      .refine((props) => Object.keys(props).length <= MAX_PLAN_PROPS, `Use at most ${MAX_PLAN_PROPS} props per event`)
      .meta({ maxProperties: MAX_PLAN_PROPS }),
  )
  .refine((plan) => Object.keys(plan).length <= MAX_PLAN_EVENTS, `Use at most ${MAX_PLAN_EVENTS} events`)
  .meta({ maxProperties: MAX_PLAN_EVENTS });

export type TrackingPlan = z.infer<typeof trackingPlanSchema>;

export const planCheckSchema = z.object({
  plan: trackingPlanSchema
    .refine((plan) => Object.keys(plan).length >= 1, "List at least one event")
    .meta({ minProperties: 1, maxProperties: MAX_PLAN_EVENTS }),
  days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS),
});

export type PlanCheckInput = z.infer<typeof planCheckSchema>;

/** The JSON type of a stored prop value, as reported in type mismatches. */
export type ValueType = PropType | "null" | "object" | "array";

/** SQLite json_each types mapped to JSON types. */
const jsonTypes: Record<string, ValueType> = {
  text: "string",
  integer: "number",
  real: "number",
  true: "boolean",
  false: "boolean",
  null: "null",
  object: "object",
  array: "array",
};

/**
 * Names that are only listed when they cannot carry personal data: up to 120 characters, without `@` or `://`
 * (the rule ingest applies to reserved event props). Others are counted as omitted.
 */
const listable = (name: string) => name.length <= 120 && !/@|:\/\//.test(name);

export interface PlannedEventResult {
  name: string;
  /** `missing`: no stored event in the window. `drift`: some prop is missing, unplanned or of another type. */
  status: "ok" | "missing" | "drift";
  /** Stored events with this name in the window. */
  count: number;
  /** The most recent events whose props were checked: min(count, SAMPLE_SIZE). */
  sampled: number;
  /** Planned props absent from some sampled events, with how many. */
  missingProps: { prop: string; events: number }[];
  /** Planned props whose sampled value had another JSON type, by type found. */
  typeMismatches: { prop: string; expected: PropType; actual: ValueType; events: number }[];
  /** Unplanned props of sampled events, most frequent first, and how many other unplanned names were not listed. */
  extraProps: { props: { prop: string; events: number }[]; omitted: number };
}

export interface PlanCheckResult {
  range: { from: number; to: number; days: number };
  limits: { sampleSize: number; unexpectedEvents: number; extraProps: number };
  summary: { plannedEvents: number; seenEvents: number; missingEvents: number; driftEvents: number; unexpectedEvents: number };
  events: PlannedEventResult[];
  /** Stored track events outside the plan and not reserved, most frequent first, and how many were not listed. */
  unexpected: { events: { name: string; count: number }[]; omitted: number };
}

const byCountThenName =
  <T extends { name?: string; prop?: string }>(count: (x: T) => number) =>
  (a: T, b: T) =>
    count(b) - count(a) || String(a.name ?? a.prop).localeCompare(String(b.name ?? b.prop));

export const createTrackingPlan = (db: DB, config: { now?: () => number } = {}) => {
  const now = config.now ?? nowMillis;
  const q = {
    count: db.prepare("SELECT COUNT(*) n FROM events WHERE app_id = ? AND kind = 'track' AND name = ? AND ts BETWEEN ? AND ?"),
    // Keys and JSON types of the newest events only; values never leave SQLite. Props that are not a JSON object
    // (never written by ingest) are read as no props; CASE is lazy, so json_type never sees invalid JSON.
    keys: db.prepare(
      `SELECT j.key key, j.type type, COUNT(*) n
       FROM (SELECT props FROM events WHERE app_id = ? AND kind = 'track' AND name = ? AND ts BETWEEN ? AND ?
             ORDER BY ts DESC LIMIT ?) e,
            json_each(CASE WHEN json_valid(e.props) THEN CASE WHEN json_type(e.props) = 'object' THEN e.props END END) j
       GROUP BY j.key, j.type`,
    ),
    names: db.prepare(
      `SELECT name, COUNT(*) n FROM events WHERE app_id = ? AND kind = 'track' AND ts BETWEEN ? AND ?
       GROUP BY name ORDER BY n DESC, name`,
    ),
  };

  const checkEvent = (appId: string, name: string, props: Record<string, PropType>, from: number, to: number) => {
    const count = (q.count.get(appId, name, from, to) as { n: number }).n;
    const sampled = Math.min(count, SAMPLE_SIZE);
    const found = new Map<string, Map<ValueType, number>>();
    if (sampled > 0)
      for (const row of q.keys.all(appId, name, from, to, SAMPLE_SIZE) as { key: string; type: string; n: number }[]) {
        const types = found.get(row.key) ?? new Map<ValueType, number>();
        const type = jsonTypes[row.type] ?? "null";
        types.set(type, (types.get(type) ?? 0) + row.n);
        found.set(row.key, types);
      }
    const missingProps: PlannedEventResult["missingProps"] = [];
    const typeMismatches: PlannedEventResult["typeMismatches"] = [];
    for (const [prop, expected] of Object.entries(props)) {
      const types = found.get(prop);
      const present = types ? [...types.values()].reduce((a, b) => a + b, 0) : 0;
      if (sampled > present) missingProps.push({ prop, events: sampled - present });
      for (const [actual, events] of types ?? [])
        if (actual !== expected) typeMismatches.push({ prop, expected, actual, events });
    }
    const extra: { prop: string; events: number }[] = [];
    let omitted = 0;
    const reserved = RESERVED_TRACK_PROPS.get(name);
    for (const [prop, types] of found) {
      if (Object.hasOwn(props, prop) || reserved?.has(prop)) continue;
      if (listable(prop)) extra.push({ prop, events: [...types.values()].reduce((a, b) => a + b, 0) });
      else omitted++;
    }
    extra.sort(byCountThenName((x) => x.events));
    omitted += Math.max(extra.length - MAX_EXTRA_PROPS, 0);
    missingProps.sort(byCountThenName((x) => x.events));
    typeMismatches.sort((a, b) => b.events - a.events || a.prop.localeCompare(b.prop) || a.actual.localeCompare(b.actual));
    const drift = missingProps.length > 0 || typeMismatches.length > 0 || extra.length > 0 || omitted > 0;
    return {
      name,
      status: count === 0 ? "missing" : drift ? "drift" : "ok",
      count,
      sampled,
      missingProps,
      typeMismatches,
      extraProps: { props: extra.slice(0, MAX_EXTRA_PROPS), omitted },
    } satisfies PlannedEventResult;
  };

  /** Compares `plan` with the app's stored track events of the last `days` days, today included. */
  const check = (appId: string, input: PlanCheckInput): PlanCheckResult => {
    const range = rangeOf(input.days, now());
    const events = Object.entries(input.plan).map(([name, props]) => checkEvent(appId, name, props, range.from, range.to));
    const unexpected: { name: string; count: number }[] = [];
    let omitted = 0;
    for (const row of q.names.iterate(appId, range.from, range.to) as Iterable<{ name: string; n: number }>) {
      if (Object.hasOwn(input.plan, row.name) || RESERVED_TRACK_EVENTS.has(row.name)) continue;
      if (unexpected.length < MAX_UNEXPECTED && listable(row.name)) unexpected.push({ name: row.name, count: row.n });
      else omitted++;
    }
    return {
      range: { from: range.from, to: range.to, days: range.days },
      limits: { sampleSize: SAMPLE_SIZE, unexpectedEvents: MAX_UNEXPECTED, extraProps: MAX_EXTRA_PROPS },
      summary: {
        plannedEvents: events.length,
        seenEvents: events.filter((e) => e.count > 0).length,
        missingEvents: events.filter((e) => e.status === "missing").length,
        driftEvents: events.filter((e) => e.status === "drift").length,
        unexpectedEvents: unexpected.length + omitted,
      },
      events,
      unexpected: { events: unexpected, omitted },
    };
  };

  return { check };
};
