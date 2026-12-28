import { describe, expect, it } from "bun:test";
import { CHECK_DELAY_MS, CHECK_EVERY_MS, planOf } from "../src/release-recommendation-checks.ts";
import { type Action, decide, type Doubt, type Situation } from "../src/release-recommendation-decision.ts";
import { evaluated, judge, type Judged, METRICS, type MetricEvidence } from "../src/release-recommendation-evidence.ts";
import { type MetricName, recommendationSettingsSchema } from "../src/release-recommendation-schemas.ts";

const metric = (name: MetricName, verdict: MetricEvidence["verdict"], over: Partial<MetricEvidence> = {}): MetricEvidence => {
  const settings = recommendationSettingsSchema.parse({}).metrics[name];
  return {
    metric: name,
    unit: METRICS[name].unit,
    higherIs: METRICS[name].higherIs,
    margin: { value: settings.margin, kind: METRICS[name].margin },
    required: settings.required,
    action: settings.action,
    verdict,
    findings: [],
    ...over,
  };
};
const situation = (evidence: MetricEvidence[], over: Partial<Situation> = {}): Situation => ({
  evidence,
  doubts: [],
  sharedUsers: 0,
  maxSharedUsers: 0.5,
  canPause: true,
  canRollBack: true,
  ...over,
});
const crashing = metric("crashes", "harm");

describe("the decision", () => {
  it("continues only when the required metrics are proven and there is no doubt", () => {
    const good = [metric("crashes", "safe"), metric("errors", "unclear")];
    expect(decide(situation(good))).toEqual({ action: "continue", reasons: [{ code: "within_margins" }], holds: [] });
    expect(decide(situation([metric("crashes", "unclear")]))).toMatchObject({
      action: "observe",
      reasons: [{ code: "not_proven", metric: "crashes" }],
    });
    expect(decide(situation([metric("crashes", "insufficient")])).action).toBe("observe");
    const doubts: Doubt[] = [
      "no_baseline",
      "too_soon",
      "no_overlap",
      "few_users",
      "short_window",
      "low_coverage",
      "hidden_crashes",
      "less_exposure",
      "low_adoption",
      "external_incident",
      "period_over",
    ];
    for (const doubt of doubts)
      expect(decide(situation(good, { doubts: [doubt] }))).toMatchObject({ action: "observe", reasons: [{ code: doubt }] });
    // More use only makes bad news weaker.
    expect(decide(situation(good, { doubts: ["more_exposure"] })).action).toBe("continue");
  });

  it("never continues a release that nobody measured", () => {
    expect(decide(situation([])).action).toBe("observe");
    expect(decide(situation([metric("errors", "insufficient")])).action).toBe("observe");
  });

  it("only goes past investigating with a worsening beyond the margin", () => {
    for (const verdict of ["worse", "early_sign"] as const)
      expect(decide(situation([metric("crashes", verdict)]))).toMatchObject({ action: "investigate", holds: [] });
    expect(decide(situation([crashing])).action).toBe("consider_rollback");
    expect(decide(situation([metric("errors", "harm")])).action).toBe("pause");
    expect(decide(situation([metric("screens", "harm")])).action).toBe("investigate");
    expect(decide(situation([metric("crashes", "harm", { action: "pause" })])).action).toBe("pause");
  });

  it("lists first the metric that asks for the most", () => {
    const { reasons } = decide(situation([metric("errors", "worse"), metric("startup", "harm"), crashing]));
    expect(reasons.map((x) => "metric" in x && x.metric)).toEqual(["crashes", "startup", "errors"]);
  });

  it("holds back a stronger action, and says why", () => {
    const cases: [over: Partial<Situation>, action: Action, holds: string[]][] = [
      [{ canRollBack: false }, "pause", ["no_rollback"]],
      [{ doubts: ["external_incident"] }, "pause", ["external_incident"]],
      [{ canPause: false, canRollBack: false }, "investigate", ["no_rollback", "nothing_to_pause"]],
      // Offered to everyone at once: there is nothing to pause, but there is somewhere to go back to.
      [{ canPause: false }, "consider_rollback", []],
      [{ doubts: ["low_coverage"] }, "investigate", ["low_coverage"]],
      [{ doubts: ["more_exposure"] }, "investigate", ["more_exposure"]],
    ];
    for (const [over, action, holds] of cases) expect(decide(situation([crashing], over))).toMatchObject({ action, holds });
  });

  it("does not trust what people do when most of them ran both releases", () => {
    const selling = [metric("purchases", "harm")];
    expect(decide(situation(selling)).action).toBe("pause");
    expect(decide(situation(selling, { sharedUsers: 0.6 }))).toMatchObject({ action: "investigate", holds: ["shared_users"] });
    expect(decide(situation([crashing], { sharedUsers: 0.6 })).action).toBe("consider_rollback");
  });
});

describe("the verdict of a figure", () => {
  const side = (value: number, low: number, high: number) => ({ value, low, high });
  const verdict = (a: ReturnType<typeof side>, b: ReturnType<typeof side>, over: Partial<Judged> = {}) =>
    judge({
      compared: { baseline: a, candidate: b, difference: null, change: null, result: "no_clear_difference", reason: null },
      users: { baseline: 1_000, candidate: 1_000 },
      kind: METRICS.crashes,
      margin: 0.02,
      shared: 0,
      enough: true,
      ...over,
    } as Judged).verdict;
  const low = side(0.01, 0.005, 0.015);

  it("separates what is proven, what matters and what is not known", () => {
    expect(verdict(low, side(0.1, 0.08, 0.12))).toBe("harm");
    // Proven to be worse, and it may or may not reach the margin.
    expect(verdict(low, side(0.035, 0.02, 0.05))).toBe("worse");
    // Proven to be worse by too little to matter.
    expect(verdict(low, side(0.02, 0.017, 0.023))).toBe("safe");
    expect(verdict(low, side(0.03, 0.005, 0.06))).toBe("unclear");
    expect(verdict(low, low)).toBe("safe");
  });

  it("takes the margin of the other metrics from the baseline, in the direction that is bad", () => {
    const startup = { kind: METRICS.startup, margin: 0.2 };
    expect(verdict(side(1_000, 980, 1_020), side(1_500, 1_450, 1_550), startup)).toBe("harm");
    expect(verdict(side(1_000, 980, 1_020), side(1_100, 1_080, 1_120), startup)).toBe("safe");
    expect(verdict(side(1_000, 980, 1_020), side(500, 490, 510), startup)).toBe("safe");
    const conversion = { kind: METRICS.conversion, margin: 0.1 };
    expect(verdict(side(0.5, 0.48, 0.52), side(0.3, 0.28, 0.32), conversion)).toBe("harm");
    expect(verdict(side(0.5, 0.48, 0.52), side(0.7, 0.68, 0.72), conversion)).toBe("safe");
  });

  it("is less certain when the same people are on both sides", () => {
    const [a, b] = [side(0.05, 0.03, 0.07), side(0.098, 0.078, 0.118)];
    const width = (shared: number) => {
      const { difference } = judge({
        compared: { baseline: a, candidate: b, result: "worse", reason: null } as Judged["compared"],
        users: { baseline: 1_000, candidate: 1_000 },
        kind: METRICS.crashes,
        margin: 0.02,
        shared,
        enough: true,
      });
      return difference!.high - difference!.low;
    };
    expect(width(500)).toBeGreaterThan(width(0));
    expect(width(1_000)).toBeCloseTo(width(0) * Math.SQRT2, 4);
  });

  it("only takes an early sign from ranges that are already apart by more than the margin", () => {
    const few = { enough: false };
    expect(verdict(side(0, 0, 0.1), side(0.6, 0.4, 0.8), few)).toBe("early_sign");
    expect(verdict(side(0, 0, 0.1), side(0.2, 0.11, 0.4), few)).toBe("insufficient");
    expect(verdict(side(0, 0, 0.1), side(0, 0, 0.1), few)).toBe("insufficient");
  });
});

describe("the metrics that are evaluated", () => {
  it("depend on the settings and never on the data", () => {
    const names = (settings: object) => evaluated(recommendationSettingsSchema.parse(settings));
    expect(names({})).toEqual(["crashes", "errors", "startup", "screens", "http", "purchases"]);
    expect(names({ conversion: "bought", metrics: { http: { enabled: false } } })).toEqual([
      "crashes",
      "errors",
      "startup",
      "screens",
      "conversion",
      "purchases",
    ]);
  });
});

describe("the plan of checks", () => {
  it("is fixed from the start, and waits for the last batches", () => {
    const start = 1_000_000;
    const at = (elapsed: number) => planOf(start, 1, start + elapsed);
    expect(at(0)).toEqual({
      startedAt: start,
      check: 0,
      checks: 4,
      readUntil: start,
      nextAt: start + CHECK_EVERY_MS + CHECK_DELAY_MS,
      over: false,
    });
    expect(at(CHECK_EVERY_MS).check).toBe(0);
    const first = at(CHECK_EVERY_MS + CHECK_DELAY_MS);
    expect(first).toMatchObject({ check: 1, readUntil: start + CHECK_EVERY_MS });
    // Asking again before the next one answers the same.
    expect(at(2 * CHECK_EVERY_MS + CHECK_DELAY_MS - 1)).toEqual(first);
    expect(at(4 * CHECK_EVERY_MS + CHECK_DELAY_MS)).toMatchObject({ check: 4, nextAt: null, over: false });
    expect(at(9 * CHECK_EVERY_MS)).toMatchObject({ check: 4, readUntil: start + 4 * CHECK_EVERY_MS, over: true });
  });
});
