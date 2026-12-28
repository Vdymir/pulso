// What a comparison says about each metric, against the worsening that matters to the app.
//
// A difference can be real and too small to matter, or large and not proven. So each metric is judged by where the
// interval of its difference falls, against zero and against its margin:
//
//   harm          all of it is beyond the margin
//   worse         all of it is on the bad side of zero, and the difference seen reaches the margin
//   safe          all of it is within the margin
//   unclear       anything else
//   insufficient  there is no interval to judge
//   early_sign    too few people to conclude, with the ranges of both sides already further apart than the margin
import { newcombe } from "./experiment.ts";
import { round } from "./metrics-base.ts";
import type { ReleaseComparison } from "./release-comparison.ts";
import type { Both } from "./release-comparison-cohorts.ts";
import type { Bounded, Compared, Estimate, Reason } from "./release-comparison-stats.ts";
import type { Limit, MetricName, MetricSettings, RecommendationSettings } from "./release-recommendation-schemas.ts";

/** From the one that decides first to the one that decides last, when a metric has several figures. */
export const VERDICTS = ["harm", "worse", "early_sign", "unclear", "insufficient", "safe"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const isSignal = (verdict: Verdict) => verdict === "harm" || verdict === "worse" || verdict === "early_sign";

type Kind = {
  /** `points`: the margin is a share of people. `relative`: a fraction of the baseline's value. */
  margin: "points" | "relative";
  higherIs: "worse" | "better";
  unit: "share" | "ms";
  /** What people do. Someone who did it on one release may have no reason to repeat it on the other. */
  behavior: boolean;
};
const share = { unit: "share", behavior: false } as const;
const time = { margin: "relative", higherIs: "worse", unit: "ms", behavior: false } as const;
const behavior = { margin: "relative", higherIs: "better", unit: "share", behavior: true } as const;
export const METRICS: Record<MetricName, Kind> = {
  crashes: { ...share, margin: "points", higherIs: "worse" },
  errors: { ...share, margin: "points", higherIs: "worse" },
  startup: time,
  screens: time,
  http: time,
  conversion: behavior,
  activation: behavior,
  purchases: behavior,
};
const NAMES = Object.keys(METRICS) as MetricName[];

/** The metrics that an app evaluates. It depends on its settings alone, never on the data, so the error can be shared. */
export const evaluated = (settings: RecommendationSettings) =>
  NAMES.filter(
    (name) =>
      settings.metrics[name].enabled && ((name !== "conversion" && name !== "activation") || settings[name] !== undefined),
  );

export interface Finding {
  /** The screen or request, when a metric has several. */
  item: string | null;
  percentile: "p50" | "p95" | null;
  users: Both<number>;
  baseline: Estimate | null;
  candidate: Estimate | null;
  /** Candidate minus baseline, wider than in the comparison when people ran both. */
  difference: { value: number; low: number; high: number } | null;
  verdict: Verdict;
  reason: Reason | null;
}
export interface MetricEvidence {
  metric: MetricName;
  unit: Kind["unit"];
  higherIs: Kind["higherIs"];
  margin: { value: number; kind: Kind["margin"] };
  required: boolean;
  /** The strongest action that this metric alone can lead to. */
  action: Limit;
  verdict: Verdict;
  findings: Finding[];
}

const bounded = (x: Estimate | null): Bounded | null =>
  x === null || x.low === null || x.high === null ? null : { rate: x.value, low: x.low, high: x.high };
const scaled = (x: Bounded, by: number): Bounded => ({ rate: x.rate * by, low: x.low * by, high: x.high * by });

export interface Judged {
  compared: Compared;
  users: Both<number>;
  kind: Kind;
  margin: number;
  /** People who ran both releases. */
  shared: number;
  /** Whether both sides have the people that the app asks for. */
  enough: boolean;
}

export const judge = ({
  compared,
  users,
  kind,
  margin,
  shared,
  enough,
}: Judged): Pick<Finding, "verdict" | "difference" | "reason"> => {
  const [a, b] = [bounded(compared.baseline), bounded(compared.candidate)];
  const [n, m] = [users.baseline, users.candidate];
  // The most that two averages can vary together when these people are in both, whatever each of them does.
  const correlation = n > 0 && m > 0 ? Math.min(shared, n, m) / Math.sqrt(n * m) : 0;
  const isWorse = kind.higherIs === "worse";
  const limit = a && kind.margin === "relative" ? a.rate * margin : margin;
  /** How far past the margin the candidate is, in the bad direction. */
  const beyond = (from: Bounded, to: Bounded) => {
    if (kind.margin === "relative")
      return isWorse ? newcombe(scaled(from, 1 + margin), to, correlation) : newcombe(to, scaled(from, 1 - margin), correlation);
    const raw = isWorse ? newcombe(from, to, correlation) : newcombe(to, from, correlation);
    return { difference: raw.difference - margin, low: raw.low - margin, high: raw.high - margin };
  };
  if (!a || !b || compared.result === "insufficient" || !enough) {
    const gap = a && b ? (isWorse ? b.low - a.high : a.low - b.high) : -1;
    const isEarly = kind.unit === "share" && (compared.reason === null || compared.reason === "few_users") && gap > limit;
    return { verdict: isEarly ? "early_sign" : "insufficient", difference: null, reason: compared.reason ?? "few_users" };
  }
  const plain = newcombe(a, b, correlation);
  const past = beyond(a, b);
  const isProven = isWorse ? plain.low > 0 : plain.high < 0;
  const verdict = past.low > 0 ? "harm" : isProven && past.difference >= 0 ? "worse" : past.high < 0 ? "safe" : "unclear";
  const digits = kind.unit === "ms" ? 2 : 6;
  return {
    verdict,
    difference: {
      value: round(plain.difference, digits)!,
      low: round(plain.low, digits)!,
      high: round(plain.high, digits)!,
    },
    reason: null,
  };
};

type Metrics = NonNullable<ReleaseComparison["metrics"]>;
type Figure = Pick<Finding, "item" | "percentile" | "users"> & { compared: Compared };
type Latency = { users: Both<number>; p50: Compared; p95: Compared };

const latency = (item: string | null, x: Latency): Figure[] =>
  (["p50", "p95"] as const).map((percentile) => ({ item, percentile, users: x.users, compared: x[percentile] }));
const people = (x: (Compared & { users: Both<number> }) | null): Figure[] =>
  x ? [{ item: null, percentile: null, users: x.users, compared: x }] : [];

const figuresOf = (m: Metrics, name: MetricName): Figure[] => {
  switch (name) {
    case "startup":
      return latency(null, m.startup);
    case "screens":
      return m.screens.rows.flatMap((x) => latency(x.screen, x));
    case "http":
      return m.http.rows.flatMap((x) => latency(`${x.method} ${x.host}${x.path}`, x));
    default:
      return people(m[name]);
  }
};

export const evidenceOf = (
  metrics: Metrics | null,
  settings: RecommendationSettings,
  shared: number,
  enough: boolean,
): MetricEvidence[] =>
  evaluated(settings).map((metric) => {
    const kind = METRICS[metric];
    const { margin, action, required }: MetricSettings = settings.metrics[metric];
    const findings = (metrics ? figuresOf(metrics, metric) : []).map(({ item, percentile, users, compared }): Finding => ({
      item,
      percentile,
      users,
      baseline: compared.baseline,
      candidate: compared.candidate,
      ...judge({ compared, users, kind, margin, shared, enough }),
    }));
    const found = new Set(findings.map((x) => x.verdict));
    const verdict =
      VERDICTS.find((v) => isSignal(v) && found.has(v)) ??
      (found.size === 1 && found.has("safe")
        ? "safe"
        : found.size === 0 || (found.size === 1 && found.has("insufficient"))
          ? "insufficient"
          : "unclear");
    return {
      metric,
      unit: kind.unit,
      higherIs: kind.higherIs,
      margin: { value: margin, kind: kind.margin },
      required,
      action,
      verdict,
      findings,
    };
  });
