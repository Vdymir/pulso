// The verdict of a fix on one platform. See protocol/issue-verification.md for what each state means.
//
// Looking again and again until the errors seem to be gone finds it sooner or later. So there is a fixed plan of checks,
// as in release-recommendation-checks.ts, whose intervals share the error, and between two checks the answer does not
// change. An error in code with the fix after a check verified it is a fact and not an estimate, so it counts at once.
import type { ExternalIncident } from "./external-incidents.ts";
import { round } from "./metrics-base.ts";
import type { Basis } from "./issue-verification-code.ts";
import { type Checked, eachCheck, type Exposure } from "./issue-verification-exposure.ts";
import type { Blocker, Group, PlatformVerdict, Reason, State } from "./issue-verification-schemas.ts";
import { differenceOf, isEnough, isLower, neededDays, outcomeOf, rateOf, type Sample } from "./issue-verification-stats.ts";
import { type Bounded, criticalValue } from "./release-comparison-stats.ts";
import { CHECK_EVERY_MS } from "./release-recommendation-checks.ts";
import type { RecommendationSettings } from "./release-recommendation-schemas.ts";

const HOUR = 3_600_000;

export interface Evidence {
  basis: Basis;
  firstSeen: number;
  /** The days before that were read, and whether retention had removed some of them. */
  from: number;
  expired: boolean;
  exposure: Exposure;
  isFlow: boolean;
  /** The first moment with an error in code with the fix after another moment, and how many there were in all. */
  errorsWithFix: { total: number; after: (at: number) => number | null };
  /** When each thing that prevents a verification was first seen, or null. */
  unknownErrorAt: number | null;
  successorAt: number | null;
  incidents: ExternalIncident[];
  settings: RecommendationSettings;
  /** Platforms that are read together. */
  family: number;
  now: number;
}

const interval = (x: Bounded, by = 1, digits = 6) => ({
  value: round(x.rate * by, digits)!,
  low: round(x.low * by, digits)!,
  high: round(x.high * by, digits)!,
});
const groupOf = (x: Sample, from: number, to: number, z: number): Group => {
  const rate = rateOf(x, z);
  return { from, to, people: x.people, days: x.days, errorDays: x.errorDays, rate: rate && interval(rate) };
};

type Verdict = Pick<
  PlatformVerdict,
  | "state"
  | "reasons"
  | "blockers"
  | "verifiedAt"
  | "regressedAt"
  | "plan"
  | "before"
  | "withFix"
  | "meanwhile"
  | "expected"
  | "difference"
  | "neededDays"
>;

export const judgePlatform = (e: Evidence): Verdict => {
  const { exposure: x, settings, firstSeen } = e;
  const { plan } = x;
  // The plan depends on the settings alone, so the critical value is the same before the first check.
  const checks = plan?.checks ?? (settings.evaluationDays * 24 * HOUR) / CHECK_EVERY_MS;
  const z = criticalValue(checks * e.family);
  const before = x.before.sample(x.linked.before.map((d) => d.person));
  const beforeApart = x.before.sample(x.apart.before.map((d) => d.person));
  const meanwhile = x.meanwhile.sample(x.linked.meanwhile.map((d) => d.person));

  const ends = plan ? Array.from({ length: plan.check }, (_, i) => plan.startedAt + (i + 1) * CHECK_EVERY_MS) : [];
  const checked: Checked[] = [...eachCheck(x, ends.length > 0 ? ends : [plan?.readUntil ?? e.now])];
  const last = checked.at(-1)!;

  /** What prevents a verification for good, whatever the errors are. */
  const fixed: Blocker[] = [];
  const block = (when: boolean, name: Blocker, list = fixed) => when && list.push(name);
  block(e.basis === "declared", "declared_only");
  block(!e.isFlow, "general_exposure");
  block(x.unknown > 1 - settings.minCoverage, "low_coverage");
  block(
    meanwhile.people >= settings.minUsers &&
      isLower(before, meanwhile, Math.min(before.people, meanwhile.people), z) &&
      !isLower(meanwhile, last.sample, Math.min(meanwhile.people, last.sample.people), z),
    "also_better_without_fix",
  );
  block(e.incidents.length > 0, "external_incident");

  const isLong = (end: number) => end - firstSeen >= settings.minHours * HOUR;
  const hasBaseline = before.errorDays > 0 && before.people >= settings.minUsers;
  const earlier = (at: number | null, end: number) => at !== null && at <= end;
  const proves = (c: Checked) =>
    c.errors === 0 &&
    isLong(c.end) &&
    !earlier(e.unknownErrorAt, c.end) &&
    !earlier(e.successorAt, c.end) &&
    isEnough(before, c.sample, c.shared, z);
  const verified = ends.length > 0 && hasBaseline && fixed.length === 0 ? checked.find(proves) : undefined;
  const regressedAt = verified ? e.errorsWithFix.after(verified.end) : null;

  const blockers = [...fixed];
  block(e.errorsWithFix.total > 0, "still_happens", blockers);
  block(e.successorAt !== null, "possible_successors", blockers);
  block(e.unknownErrorAt !== null, "unknown_errors", blockers);

  const reasons: Reason[] = [];
  const conclude = (): State => {
    const insufficient = (reason: Reason): State => {
      reasons.push(reason, ...(plan?.over ? (["period_over"] as const) : []));
      return "insufficient";
    };
    if (regressedAt !== null) return "regressed";
    if (before.errorDays === 0) return insufficient(e.expired ? "baseline_expired" : "no_baseline");
    if (before.people < settings.minUsers || !plan) return insufficient("few_people");
    if (ends.length === 0) return insufficient("too_soon");
    if (!isLong(last.end)) return insufficient("short_window");
    const outcomes = [outcomeOf(before, last.sample, last.shared, z)];
    // The errors that nobody can place on the flow have their own rate, and it must be better too.
    if (last.apart.errorDays > 0) outcomes.push(outcomeOf(beforeApart, last.apart, last.shared, z));
    if (outcomes.includes("same")) return "persists";
    if (outcomes.includes("little")) return insufficient("little_exposure");
    if (outcomes.includes("unclear")) return insufficient("unclear");
    return blockers.length === 0 && outcomes.every((o) => o === "none") ? "verified" : "improved";
  };
  const state = conclude();

  const rate = rateOf(before, z);
  const difference = differenceOf(before, last.sample, last.shared, z);
  const isOpen = state === "insufficient" && before.errorDays > 0 && !isEnough(before, last.sample, last.shared, z);
  return {
    state,
    reasons,
    blockers: state === "improved" ? blockers : [],
    verifiedAt: state === "verified" || state === "regressed" ? verified!.end : null,
    regressedAt,
    plan,
    before: groupOf(before, e.from, firstSeen, z),
    withFix: groupOf(last.sample, firstSeen, last.end, z),
    meanwhile: meanwhile.days > 0 ? groupOf(meanwhile, firstSeen, last.end, z) : null,
    expected: rate && last.sample.days > 0 ? interval(rate, last.sample.days, 2) : null,
    difference: difference && interval({ rate: difference.difference, low: difference.low, high: difference.high }),
    neededDays: isOpen ? neededDays(before, last.sample, last.shared, z) : null,
  };
};
