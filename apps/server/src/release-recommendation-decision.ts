// From the evidence to one recommendation. A pure function: the same evidence always gives the same answer, with its
// reasons, and it changes nothing. See protocol/release-recommendation.md.
import { type MetricEvidence, isSignal, METRICS } from "./release-recommendation-evidence.ts";
import type { MetricName } from "./release-recommendation-schemas.ts";

/** From the calmest to the most urgent. */
export const ACTIONS = ["continue", "observe", "investigate", "pause", "consider_rollback"] as const;
export type Action = (typeof ACTIONS)[number];
export const severity = (action: Action) => ACTIONS.indexOf(action);

/** Why the evidence is not enough to go on. */
export type Doubt =
  | "no_baseline" // There is nothing to compare it with.
  | "too_soon" // The first check has not come yet.
  | "no_overlap" // The two releases were never seen in the same period.
  | "few_users" // A side has fewer people than the app asks for.
  | "short_window" // Both were in use for less time than the app asks for.
  | "low_coverage" // Too many records do not say what they ran.
  | "hidden_crashes" // More crash reports of the candidate are outside its rate than its margin allows.
  | "less_exposure" // People used the candidate much less, so there was less time for anything to fail.
  | "more_exposure" // People used the candidate much more, so there was more time for anything to fail.
  | "low_adoption" // Far fewer people were seen running it than were offered it.
  | "external_incident" // Something outside the app happened meanwhile.
  | "period_over"; // The evaluation ended, and nothing after it was read.

/** Doubts about the figures themselves. With them, a difference is something to look into and no more. */
const UNTRUSTED: readonly Doubt[] = ["low_coverage", "more_exposure"];
/** These only weaken bad news, so they do not hold back a release that does well. */
const HARMLESS: readonly Doubt[] = ["more_exposure"];

/** Why the recommendation is not a stronger one. */
export type Hold =
  | Doubt
  | "shared_users" // Most people ran both, which distorts what they do.
  | "no_rollback" // There is no earlier update that is known to work.
  | "nothing_to_pause"; // The candidate has no open rollout in Pulso.

export type Cause =
  | { code: "signal"; metric: MetricName; verdict: MetricEvidence["verdict"] }
  | { code: "not_proven"; metric: MetricName }
  | { code: Doubt }
  | { code: "within_margins" };

export interface Situation {
  evidence: MetricEvidence[];
  doubts: Doubt[];
  /** People who ran both, over the smaller side. */
  sharedUsers: number;
  maxSharedUsers: number;
  canPause: boolean;
  canRollBack: boolean;
}

export const decide = (x: Situation): { action: Action; reasons: Cause[]; holds: Hold[] } => {
  const holds = new Set<Hold>();
  const signals = x.evidence.filter((e) => isSignal(e.verdict));
  if (signals.length > 0) {
    const reach = (e: MetricEvidence): Action => {
      if (e.verdict !== "harm" || e.action === "investigate") return "investigate";
      if (METRICS[e.metric].behavior && x.sharedUsers > x.maxSharedUsers) {
        holds.add("shared_users");
        return "investigate";
      }
      return e.action === "rollback" ? "consider_rollback" : "pause";
    };
    const reached = signals.map((e) => ({ e, action: reach(e) }));
    let action = reached.reduce<Action>((top, r) => (severity(r.action) > severity(top) ? r.action : top), "investigate");
    const wanted = severity(action);
    const hold = (when: boolean, reason: Hold, instead: Action) => {
      if (!when) return;
      holds.add(reason);
      action = instead;
    };
    if (wanted > severity("investigate")) for (const doubt of UNTRUSTED) hold(x.doubts.includes(doubt), doubt, "investigate");
    // Each step down is checked again: without anything to pause, the only thing left is to look into it.
    if (action === "consider_rollback") {
      hold(x.doubts.includes("external_incident"), "external_incident", "pause");
      hold(!x.canRollBack, "no_rollback", "pause");
    }
    if (action === "pause") hold(!x.canPause, "nothing_to_pause", "investigate");
    // The metric that asks for the most goes first.
    const reasons = reached
      .toSorted((a, b) => severity(b.action) - severity(a.action))
      .map(({ e }): Cause => ({ code: "signal", metric: e.metric, verdict: e.verdict }));
    return { action, reasons, holds: [...holds] };
  }
  const missing: Cause[] = [
    ...x.doubts.filter((doubt) => !HARMLESS.includes(doubt)).map((code): Cause => ({ code })),
    ...x.evidence.filter((e) => e.required && e.verdict !== "safe").map((e): Cause => ({ code: "not_proven", metric: e.metric })),
  ];
  // Without a metric to prove, nothing would hold back a release that nobody measured.
  if (missing.length === 0 && x.evidence.some((e) => e.verdict === "safe"))
    return { action: "continue", reasons: [{ code: "within_margins" }], holds: [] };
  return {
    action: "observe",
    reasons: missing.length > 0 ? missing : x.evidence.map((e): Cause => ({ code: "not_proven", metric: e.metric })),
    holds: [],
  };
};
