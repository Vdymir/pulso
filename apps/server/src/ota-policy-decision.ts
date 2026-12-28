// Whether a recommendation is enough for Pulso to pause a rollout without asking. A pure function, stricter than the
// recommendation: a person who reads "pause" can weigh a doubt, and an automatic pause cannot.
import type { Doubt } from "./release-recommendation-decision.ts";
import type { Recommendation } from "./release-recommendation.ts";

/** Doubts that could explain the difference by something other than the update. */
const UNSETTLED: readonly Doubt[] = ["low_coverage", "more_exposure", "external_incident", "period_over"];

export type Verdict = {
  outcome: "paused" | "kept";
  /** `regression`, or everything that kept it from pausing: `not_recommended` or a doubt. */
  reasons: string[];
};

export const judgePause = ({
  action,
  reasons,
  doubts,
  evidence,
}: Pick<Recommendation, "action" | "reasons" | "doubts" | "evidence">): Verdict => {
  // A metric that is proven to be worse by more than its margin, and that the app lets lead to a pause.
  const harmed = evidence.filter((e) => e.verdict === "harm" && e.action !== "investigate").map((e) => e.metric);
  const isRegression =
    (action === "pause" || action === "consider_rollback") &&
    reasons.some((x) => x.code === "signal" && harmed.includes(x.metric));
  if (!isRegression) return { outcome: "kept", reasons: ["not_recommended"] };
  const unsettled = doubts.filter((doubt) => UNSETTLED.includes(doubt));
  return unsettled.length > 0 ? { outcome: "kept", reasons: unsettled } : { outcome: "paused", reasons: ["regression"] };
};
