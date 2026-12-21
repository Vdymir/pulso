// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { ExperimentArm, ExperimentResults, GuardrailResult, Principal, SavedExperiment } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { callText, ExperimentsTab, intervalScale, intervalTone } from "../src/tabs/Experiments.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};
const editor: Principal = {
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "editor",
  permissions: ["read", "write"],
  appIds: null,
};
const saved: SavedExperiment = {
  id: "x1",
  key: "paywall",
  name: "New paywall",
  hypothesis: "Cheaper first month",
  control: "control",
  variants: [
    { name: "control", weight: 50 },
    { name: "v2", weight: 50 },
  ],
  goal: "buy",
  windowHours: null,
  start: null,
  end: null,
  status: "running",
  guardrails: [],
  startedAt: 1,
  stoppedAt: null,
  createdBy: "self",
  createdAt: 1,
  updatedAt: 1,
};

type Interval = [low: number, high: number];
const arm = (variant: string, rate: Interval | null, arpu: Interval = [0, 0], revenue = 100): ExperimentArm => ({
  variant,
  users: 1000,
  converted: 100,
  rate: 0.1,
  low: 0.08,
  high: 0.12,
  revenue,
  arpu: 1,
  isControl: rate === null,
  vsControl: rate && {
    control: "control",
    difference: (rate[0] + rate[1]) / 2,
    low: rate[0],
    high: rate[1],
    relativeLift: null,
    significant: rate[0] > 0 || rate[1] < 0,
    lowSample: false,
    arpuDifference: (arpu[0] + arpu[1]) / 2,
    arpuLow: arpu[0],
    arpuHigh: arpu[1],
  },
});

const results = (
  verdict: Partial<ExperimentResults["verdict"]>,
  arms: ExperimentArm[],
  guardrails: GuardrailResult[] = [],
): ExperimentResults => ({
  experiment: saved,
  run: { start: 1, end: null, elapsedDays: 10, minDays: 7, minUsersPerArm: 100, computedAt: 2 },
  arms: [arm("control", null), ...arms],
  srm: {
    checked: true,
    threshold: 0.001,
    users: 2000,
    chiSquare: 0.1,
    degreesOfFreedom: 1,
    pValue: 0.7436,
    mismatch: false,
    variants: [
      { variant: "control", users: 1000, expectedUsers: 1000, expectedShare: 0.5, observedShare: 0.494 },
      { variant: "v2", users: 1000, expectedUsers: 1000, expectedShare: 0.5, observedShare: 0.506 },
    ],
    unexpected: [],
  },
  guardrails,
  verdict: { state: "better", reasons: [], winner: "v2", variants: { v2: "better" }, ...verdict },
});

const crashes = (intervals: Record<string, Interval>): GuardrailResult => ({
  type: "crashes",
  unit: "users",
  worse: Object.keys(intervals).filter((v) => intervals[v]![0] > 0),
  variants: [
    { variant: "control", isControl: true, n: 100, count: 5, rate: 0.05, low: 0.02, high: 0.1, vsControl: null, worse: false },
    ...Object.entries(intervals).map(([variant, [low, high]]) => ({
      variant,
      isControl: false,
      n: 100,
      count: 5,
      rate: 0.05,
      low: 0.02,
      high: 0.1,
      vsControl: { difference: (low + high) / 2, low, high, lowSample: false },
      worse: low > 0,
    })),
  ],
});

it("says what the intervals support and nothing more", () => {
  const up: Interval = [0.02, 0.2];
  expect(callText(results({}, [arm("v2", up, [-1, 2])]))).toBe("v2 converts better. Whether it earns more is still unclear.");
  expect(callText(results({}, [arm("v2", up, [1, 2])]))).toBe("v2 converts better. It earns more per user too.");
  expect(callText(results({}, [arm("v2", up, [-2, -1])]))).toBe("v2 converts better. But it earns less per user.");
  expect(callText(results({}, [arm("v2", up)], [crashes({ v2: [0.01, 0.1] })]))).toStartWith(
    "v2 converts better, but got worse on: Crash rate.",
  );
  // Nothing about revenue while the app has none.
  const free = results({}, [arm("v2", up, [0, 0], 0)]);
  free.arms[0]!.revenue = 0;
  expect(callText(free)).toBe("v2 converts better.");

  const none = { winner: null, variants: {} };
  expect(callText(results({ ...none, state: "inconclusive" }, [arm("v2", [-0.1, 0.1], [-1, 1])]))).toBe(
    "No clear difference in conversion.",
  );
  expect(callText(results({ ...none, state: "worse", variants: { v2: "worse" } }, [arm("v2", [-0.2, -0.1], [-1, 1])]))).toBe(
    "Worse than control: v2.",
  );
  // An early interval that misses zero is not a result, and neither is one with a broken split.
  expect(callText(results({ ...none, state: "collecting" }, [arm("v2", up, [1, 2])]))).toBe("It is too early to call.");
  expect(callText(results({ ...none, state: "srm" }, [arm("v2", up, [1, 2])]))).not.toContain("better");
});

it("colors an interval only when all of it is on one side of zero", () => {
  expect(intervalTone({ low: 0.01, high: 0.2 }, "up")).toBe("good");
  expect(intervalTone({ low: -0.2, high: -0.01 }, "up")).toBe("bad");
  expect(intervalTone({ low: -0.2, high: -0.01 }, "down")).toBe("good");
  expect(intervalTone({ low: 0, high: 0.2 }, "up")).toBeNull();
  expect(intervalTone({ low: -0.01, high: 0.2 }, "down")).toBeNull();
  const [from, to] = intervalScale([
    { low: 0.1, high: 0.2 },
    { low: 0.05, high: 0.4 },
  ]);
  expect(from).toBeLessThan(0);
  expect(to).toBeGreaterThan(0.4);
  expect(intervalScale([{ low: 0, high: 0 }])).toEqual([-0.16, 0.16]);
});

const open = async (r: ExperimentResults, sub = ["x1"]) => {
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url).split("?")[0] as string;
    if (path.endsWith("/results")) return Response.json(r);
    if (path.endsWith("/saved/x1")) return Response.json(r.experiment);
    if (path.endsWith("/saved"))
      return Response.json({
        experiments: [saved, { ...saved, id: "x2", name: "Old one", status: "stopped" }, { ...saved, id: "x3", status: "draft" }],
      });
    return Response.json([]);
  });
  render(
    <AccessProvider principal={editor}>
      <ExperimentsTab app={app} days={30} sub={sub} reloadApp={() => {}} />
    </AccessProvider>,
  );
  await act(async () => {});
};

it("draws early results without color and mature ones with it", async () => {
  const v2 = arm("v2", [0.02, 0.2], [-1, 2]);
  await open(results({ state: "collecting", winner: null, variants: {} }, [v2]));
  const early = within(await screen.findByTestId("verdict")).getByRole("img", { name: /from \+2.0 to \+20.0/ });
  expect(early.className).not.toContain("good");
  cleanup();
  await open(results({}, [v2]));
  const verdict = within(await screen.findByTestId("verdict"));
  expect(verdict.getByRole("img", { name: "+11.0, 95% interval from +2.0 to +20.0" }).className).toContain("good");
  expect(verdict.getByRole("img", { name: "+$0.50, 95% interval from −$1.00 to +$2.00" }).className).toBe("interval");
  expect(screen.getByTestId("split-check").textContent).toBe("Traffic split 49.4 / 50.6, as expected (p = 0.74)");
});

it("gives each variant its own line inside a guardrail", async () => {
  const three = results({}, [arm("v2", [0.02, 0.2]), arm("v3", [-0.1, 0.1])], [crashes({ v2: [0.01, 0.1], v3: [-0.2, 0.1] })]);
  await open(three);
  const guardrail = await screen.findByTestId("guardrail-crashes");
  const rows = within(guardrail).getAllByRole("row");
  expect(rows[0]!.textContent).toContain("Crash rate");
  expect(rows[0]!.textContent).toContain("Worse");
  expect(rows[1]!.textContent).toContain("v3");
  expect(rows[1]!.textContent).toContain("No clear change");
  expect(guardrail.textContent).toContain("Significantly worse: v2");
});

it("separates running, unstarted and finished experiments", async () => {
  await open(results({}, []), []);
  const titles = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
  expect(titles).toEqual(["Running", "Not started", "Finished", "Compare any two groups"]);
  expect(screen.getByRole("link", { name: "Old one" }).getAttribute("href")).toBe("#/apps/app_1/experiments/x2");
});

it("takes the reader to the field that needs a fix", async () => {
  await open(results({}, []), ["x1", "edit"]);
  fireEvent.change(await screen.findByLabelText("Variant 2"), { target: { value: "control" } });
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Edit experiment" }));
  });
  expect(screen.getByRole("alert").textContent).toBe("Each variant needs a different value.");
  expect(document.activeElement).toBe(screen.getByLabelText("Variant 2"));
});
