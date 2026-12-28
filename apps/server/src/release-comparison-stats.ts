// Estimates of a release comparison, with their uncertainty.
//
// Shares of users get a Wilson interval, and percentiles a Woodruff one: the interval of the share of measurements
// below the percentile, read back on the measurements. The variance of that share is counted by user, because the
// measurements of one person are not independent. Both differences combine the two intervals as Newcombe does.
//
// A family is a list of comparisons that are read together, such as ten screens. Its intervals are wider (Bonferroni),
// so that all of them hold at once with 95 % confidence.
import { newcombe, wilson } from "./experiment.ts";
import { round } from "./metrics-base.ts";
import { percentile } from "./util.ts";

export const CONFIDENCE = 0.95;
/** Fewest users on each side for a share. */
export const MIN_USERS = 100;
/** Fewest users on each side for a percentile. A p95 usually needs more, or its interval has no upper end. */
export const MIN_MEASURED_USERS = 30;
/** Smallest change of a percentile that counts, as a fraction of the baseline's. */
export const MIN_CHANGE = 0.05;

export type Result = "worse" | "better" | "no_clear_difference" | "insufficient";
/** Why there is not enough evidence. */
export type Reason =
  | "no_overlap" // The two releases were never seen in the same period.
  | "no_data" // Neither side has what the metric counts.
  | "few_users" // A side has fewer users than the metric needs.
  | "follow_up" // It would have enough users, but too few have had the whole follow-up time.
  | "different_sources" // The app starts of the two sides count from different moments.
  | "wide_tail"; // Too few measurements beyond the percentile to bound it.

export interface Estimate {
  value: number;
  low: number | null;
  high: number | null;
}
export interface Compared {
  baseline: Estimate | null;
  candidate: Estimate | null;
  /** Candidate minus baseline, in the unit of the metric. */
  difference: { value: number; low: number; high: number } | null;
  /** The difference as a fraction of the baseline. */
  change: number | null;
  result: Result;
  reason: Reason | null;
}

/** Inverse of the standard normal distribution (Acklam's approximation), for p above a half. */
const normalQuantile = (p: number) => {
  const at = (coefficients: number[], x: number) => coefficients.reduce((sum, c) => sum * x + c, 0);
  if (p > 0.97575) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    const top = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968];
    const bottom = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416, 1];
    return -at([...top, 2.938163982698783], q) / at(bottom, q);
  }
  const q = p - 0.5;
  const top = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716];
  const bottom = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572, 1];
  return (at([...top, 2.506628277459239], q * q) * q) / at(bottom, q * q);
};
/** Critical value for each comparison of a family, so that all its intervals hold together. */
export const criticalValue = (family: number) => normalQuantile(1 - (1 - CONFIDENCE) / (2 * Math.max(family, 1)));

const missing = (reason: Reason): Compared => ({
  baseline: null,
  candidate: null,
  difference: null,
  change: null,
  result: "insufficient",
  reason,
});

export type Bounded = { rate: number; low: number; high: number };
const judge = (baseline: Bounded, candidate: Bounded, higherIs: "worse" | "better", digits: number, minChange: number) => {
  const { difference, low, high } = newcombe(baseline, candidate);
  const change = baseline.rate > 0 ? difference / baseline.rate : null;
  const clear = (low > 0 || high < 0) && (change === null || Math.abs(change) >= minChange);
  const lowerIs = higherIs === "worse" ? "better" : "worse";
  return {
    difference: { value: round(difference, digits)!, low: round(low, digits)!, high: round(high, digits)! },
    change: round(change, 4),
    result: !clear ? ("no_clear_difference" as const) : low > 0 ? higherIs : lowerIs,
  };
};

export interface Share {
  users: number;
  count: number;
}
/** Two shares of users. Without `count` on either side it says there is no data, because zero may mean "not measured". */
export const compareShares = (
  baseline: Share,
  candidate: Share,
  options: { higherIs: "worse" | "better"; family?: number; empty?: Reason | null; short?: Reason },
): Compared => {
  if (options.empty) return missing(options.empty);
  const z = criticalValue(options.family ?? 1);
  const arm = ({ users, count }: Share) => (users > 0 ? wilson(count, users, z) : null);
  const estimate = (x: Bounded | null): Estimate | null =>
    x && { value: round(x.rate, 6)!, low: round(x.low, 6)!, high: round(x.high, 6)! };
  const [a, b] = [arm(baseline), arm(candidate)];
  const shown = { baseline: estimate(a), candidate: estimate(b) };
  if (!a || !b || Math.min(baseline.users, candidate.users) < MIN_USERS)
    return { ...missing(options.short ?? "few_users"), ...shown };
  return { ...shown, ...judge(a, b, options.higherIs, 6, 0), reason: null };
};

/** Measurements of one side, by user. */
export type Measured = Map<string, number[]>;
export const measurements = (side: Measured) => [...side.values()].reduce((sum, own) => sum + own.length, 0);

/** The percentiles of one side with their intervals. An end is null when the measurements do not reach it. */
export const quantiles = (side: Measured, z: number) => {
  const sorted = [...side.values()].flat().sort((a, b) => a - b);
  return (p: number): Estimate | null => {
    const value = percentile(sorted, p);
    if (value === null) return null;
    const below = sorted.findLastIndex((x) => x <= value) + 1;
    const share = below / sorted.length;
    let squares = 0;
    for (const own of side.values()) squares += (own.filter((x) => x <= value).length - share * own.length) ** 2;
    const users = side.size;
    const error = users > 1 ? Math.sqrt((squares * users) / (users - 1)) / sorted.length : Infinity;
    const end = (at: number) => (at > 0 && at < 1 ? percentile(sorted, at) : null);
    return { value, low: end(p - z * error), high: end(p + z * error) };
  };
};

export const compareQuantiles = (
  baseline: Estimate | null,
  candidate: Estimate | null,
  users: number,
  empty?: Reason | null,
): Compared => {
  const shown = { baseline, candidate };
  if (empty) return { ...missing(empty), ...shown };
  if (!baseline || !candidate || users < MIN_MEASURED_USERS) return { ...missing("few_users"), ...shown };
  const bounded = ({ value, low, high }: Estimate) => (low === null || high === null ? null : { rate: value, low, high });
  const [a, b] = [bounded(baseline), bounded(candidate)];
  if (!a || !b) return { ...missing("wide_tail"), ...shown };
  return { ...shown, ...judge(a, b, "worse", 2, MIN_CHANGE), reason: null };
};
