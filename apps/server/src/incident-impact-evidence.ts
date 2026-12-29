// How strong the evidence is that an outage reached the apps, by fixed rules (protocol/incident-impact.md). It says what
// supports it, what is against it and what is not known, and never what caused what.
import {
  AGAINST,
  type Against,
  IMPACT_LIMITS as LIMITS,
  type Level,
  type Limit,
  LIMITS_OF_EVIDENCE,
  type Measure,
  type MeasureName,
} from "./incident-impact-schemas.ts";
import { compare, type Units, totalsOf } from "./incident-impact-stats.ts";
import type { Phase } from "./incident-impact-windows.ts";
import { criticalValue } from "./release-comparison-stats.ts";
import type { ServiceFlow } from "./service-telemetry-schemas.ts";

/** An open incident has a new answer at each checkpoint, and another one when it ends. */
export const LOOKS = LIMITS.checkpointsMs.length + 1;
export type ByPhase = Record<Phase, Units>;
export interface Counted {
  measure: MeasureName;
  flow: ServiceFlow | null;
  units: ByPhase;
}

/** Compares every measure. They share the error with each other and with every look at an open incident. */
export const measure = (counted: readonly Counted[], sides: { before: boolean; after: boolean }): Measure[] => {
  const z = criticalValue(LOOKS * counted.length);
  return counted.map(({ measure: name, flow, units }) => {
    const worseWhen = flow ? "lower" : "higher";
    // Whether it was already high is a reason to doubt, so it takes less to say it than to say that something rose.
    const side = (phase: "before" | "after") =>
      sides[phase] ? compare(totalsOf(units[phase]), { worseWhen, z: criticalValue(1) }).result : "insufficient";
    const totals = totalsOf(units.outage);
    // Nobody looks for this one among many: it is asked of the measures that every incident has.
    const alone = compare(totals, { worseWhen, z: criticalValue(1) }).difference;
    const ruledOut = alone !== null && (flow ? -alone.low : alone.high) < LIMITS.ruledOut;
    return {
      measure: name,
      flow,
      worseWhen,
      ...compare(totals, { worseWhen, z }),
      ruledOut,
      before: side("before"),
      after: side("after"),
    };
  });
};

const CONTROL = { service_failures: "other_failures", service_slow: "other_slow" } as const;
const BLOCKS: readonly Against[] = [
  "began_before",
  "goes_on_after",
  "other_requests_too",
  "release",
  "external_incident",
  "shared_host",
];

export interface Facts {
  measures: readonly Measure[];
  /** Whether something says which requests go to the service. */
  joined: boolean;
  activity: "usual" | "fewer" | "stopped" | "unknown";
  settled: boolean;
  recovered: boolean;
  release: boolean;
  externalIncident: boolean;
  sharedHost: boolean;
  otherServiceDown: boolean;
  /** What is already known to be missing. */
  limits: readonly Limit[];
}
export interface Evidence {
  level: Level;
  supports: (MeasureName | "other_requests_steady")[];
  against: { code: Against; blocks: boolean }[];
  limits: Limit[];
}

export const decide = (x: Facts): Evidence => {
  const of = (name: MeasureName) => x.measures.find((m) => m.measure === name);
  const worse = x.measures.filter((m) => m.result === "worse");
  const service = worse.filter((m) => m.measure === "service_failures" || m.measure === "service_slow");
  const own = worse.filter((m) => m.measure !== "other_failures" && m.measure !== "other_slow");
  const [failures, errors] = [of("service_failures"), of("errors")];
  const against = new Set<Against>();
  const limits = new Set<Limit>(x.limits);

  // Requests to other places say what the network of people was like. Their rise must be clearly smaller.
  const steady = service.some((m) => {
    const other = of(CONTROL[m.measure as keyof typeof CONTROL]);
    return other?.difference && other.result !== "worse" && m.difference!.low > other.difference.high;
  });
  const controls = service.map((m) => of(CONTROL[m.measure as keyof typeof CONTROL]));
  if (service.length > 0 && controls.every((m) => !m?.difference)) limits.add("no_control");
  else if (service.length > 0 && !steady) against.add("other_requests_too");

  // What rose is what must not have risen before nor go on after.
  const main = service.length > 0 ? service : own;
  if (main.some((m) => m.before === "worse")) against.add("began_before");
  if (x.recovered && main.some((m) => m.after === "worse")) against.add("goes_on_after");
  if (own.length > 0) {
    if (x.release) against.add("release");
    if (x.externalIncident) against.add("external_incident");
    if (x.otherServiceDown) against.add("other_service_down");
    if (x.sharedHost && service.length > 0) against.add("shared_host");
    if (service.length === 0 && failures && failures.result !== "insufficient") against.add("service_requests_steady");
  }

  if (!x.joined) limits.add("no_join");
  else if (!failures?.outage && !failures?.usual) limits.add("no_requests");
  if (!x.measures.some((m) => m.measure === "flow")) limits.add("no_flows");
  const needed = x.joined && !limits.has("no_requests") ? [failures, errors] : [errors];
  if (needed.some((m) => m?.reason === "few_people" || m?.reason === "no_data")) limits.add("few_people");
  if (needed.some((m) => m?.reason === "few_days")) limits.add("few_days");
  if (own.length === 0 && needed.some((m) => m?.result === "no_clear_change" && !m.ruledOut)) limits.add("wide_range");
  if (x.activity === "stopped") limits.add("telemetry_stopped");
  if (x.activity === "fewer") limits.add("fewer_people");
  if (!x.settled) limits.add("still_arriving");

  const blocked = [...against].some((code) => BLOCKS.includes(code));
  // Without people, or while their telemetry may still come, silence is not health.
  const ruledOut = (m: Measure | undefined) => m?.result === "no_clear_change" && m.ruledOut;
  const quiet = x.settled && (x.activity === "usual" || x.activity === "unknown") && needed.every(ruledOut);
  const level: Level =
    service.length > 0
      ? steady && !blocked
        ? "service_only"
        : "service_requests"
      : own.length > 0
        ? "same_time"
        : quiet
          ? "no_rise"
          : "not_measured";
  return {
    level,
    supports: [...new Set(own.map((m) => m.measure)), ...(steady ? (["other_requests_steady"] as const) : [])],
    against: AGAINST.filter((code) => against.has(code)).map((code) => ({ code, blocks: BLOCKS.includes(code) })),
    limits: LIMITS_OF_EVIDENCE.filter((code) => limits.has(code)),
  };
};
