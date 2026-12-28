import { expect, it } from "bun:test";
import { judgePause } from "../src/ota-policy-decision.ts";
import type { MetricEvidence } from "../src/release-recommendation-evidence.ts";

const evidence = (over: Partial<MetricEvidence> = {}): MetricEvidence => ({
  metric: "crashes",
  unit: "share",
  higherIs: "worse",
  margin: { value: 0.005, kind: "points" },
  required: true,
  action: "rollback",
  verdict: "harm",
  findings: [],
  ...over,
});
type Input = Parameters<typeof judgePause>[0];
const judge = (over: Partial<Input> = {}) =>
  judgePause({
    action: "pause",
    reasons: [{ code: "signal", metric: "crashes", verdict: "harm" }],
    doubts: [],
    evidence: [evidence()],
    ...over,
  });

it("pauses only for a proven regression that the app lets lead to a pause", () => {
  expect(judge()).toEqual({ outcome: "paused", reasons: ["regression"] });
  expect(judge({ action: "consider_rollback" }).outcome).toBe("paused");
  for (const action of ["continue", "observe", "investigate"] as const)
    expect(judge({ action })).toEqual({ outcome: "kept", reasons: ["not_recommended"] });
  for (const over of [{ verdict: "worse" }, { verdict: "early_sign" }, { verdict: "insufficient" }, { action: "investigate" }])
    expect(judge({ evidence: [evidence(over as Partial<MetricEvidence>)] }).outcome).toBe("kept");
});

it("leaves to people what could have another explanation, and not what only hides more problems", () => {
  for (const doubt of ["low_coverage", "more_exposure", "external_incident", "period_over"] as const)
    expect(judge({ doubts: [doubt] })).toEqual({ outcome: "kept", reasons: [doubt] });
  expect(judge({ doubts: ["hidden_crashes", "less_exposure", "low_adoption", "short_window"] }).outcome).toBe("paused");
});
