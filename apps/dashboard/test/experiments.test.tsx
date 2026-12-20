// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { ExperimentResults, Principal, SavedExperiment } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { blankDraft, ExperimentsTab, flagVariants, toInput, type ExperimentResult } from "../src/tabs/Experiments.tsx";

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

const rows: ExperimentResult[] = [
  {
    variant: "a",
    users: 20,
    converted: 2,
    rate: 0.1,
    low: 0.03,
    high: 0.3,
    revenue: 0,
    arpu: 0,
    crossovers: 0,
    isControl: false,
  },
  { variant: "control", users: 20, converted: 1, rate: 0.05, low: 0.01, high: 0.24, revenue: 0, arpu: 0, isControl: true },
];
rows[0]!.vsControl = {
  control: "control",
  difference: 0.05,
  low: -0.12,
  high: 0.22,
  relativeLift: 1,
  significant: false,
  lowSample: true,
  arpuDifference: 0,
  arpuLow: 0,
  arpuHigh: 0,
};
rows[1]!.vsControl = null;

it("sends the run boundaries and shows each variant against the control", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(String(url));
    return Response.json(rows);
  });
  render(<ExperimentsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  fireEvent.change(screen.getByLabelText("Flag"), { target: { value: "paywall" } });
  fireEvent.change(screen.getByLabelText("Conversion event"), { target: { value: "buy" } });
  fireEvent.change(screen.getByLabelText("Run start"), { target: { value: "2026-12-01T00:00" } });
  fireEvent.change(screen.getByLabelText("Conversion window in hours"), { target: { value: "48" } });
  fireEvent.click(screen.getByText("Compare"));
  const versus = await screen.findByTestId("versus-a");
  // The saved experiments list loads first; the comparison is the request with a flag key.
  const query = new URL(urls.find((u) => u.includes("key=")) as string, "http://x").searchParams;
  expect(query.get("key")).toBe("paywall");
  expect(query.get("start")).toBe(new Date("2026-12-01T00:00").toISOString());
  expect(query.get("windowHours")).toBe("48");
  expect(query.has("end")).toBe(false);
  expect(versus.textContent).toContain("a vs. control");
  expect(versus.textContent).toContain("Low sample");
  expect(versus.textContent).toContain("no clear difference");
  expect(screen.queryByTestId("versus-control")).toBeNull();
});

// ───────── Saved experiments ─────────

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
  guardrails: [{ type: "crashes" }, { type: "latency", name: "app.start" }],
  startedAt: 1,
  stoppedAt: null,
  createdBy: "self",
  createdAt: 1,
  updatedAt: 1,
};

const resultsOf = (
  verdict: Partial<ExperimentResults["verdict"]>,
  srm: Partial<ExperimentResults["srm"]> = {},
  guardrails: ExperimentResults["guardrails"] = [],
): ExperimentResults => ({
  experiment: saved,
  run: { start: 1, end: null, elapsedDays: 10, minDays: 7, minUsersPerArm: 100, computedAt: 2 },
  arms: [
    {
      variant: "control",
      users: 1000,
      converted: 100,
      rate: 0.1,
      low: 0.08,
      high: 0.12,
      revenue: 0,
      arpu: 0,
      isControl: true,
      vsControl: null,
    },
    {
      variant: "v2",
      users: 800,
      converted: 200,
      rate: 0.25,
      low: 0.22,
      high: 0.28,
      revenue: 0,
      arpu: 0,
      isControl: false,
      vsControl: { ...rows[0]!.vsControl!, difference: 0.15, low: 0.12, high: 0.18, significant: true, lowSample: false },
    },
  ],
  srm: {
    checked: true,
    threshold: 0.001,
    users: 1800,
    chiSquare: 22.2,
    degreesOfFreedom: 1,
    pValue: 2.4e-6,
    mismatch: true,
    variants: [
      { variant: "control", users: 1000, expectedUsers: 900, expectedShare: 0.5, observedShare: 0.5556 },
      { variant: "v2", users: 800, expectedUsers: 900, expectedShare: 0.5, observedShare: 0.4444 },
    ],
    unexpected: [],
    ...srm,
  },
  guardrails,
  verdict: { state: "srm", reasons: ["srm"], winner: null, variants: {}, ...verdict },
});

type Call = { method: string; path: string; body: any };
const serve = (routes: Record<string, (call: Call) => unknown>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("?")[0] as string;
    const call = { method: init.method ?? "GET", path, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const route = routes[`${call.method} ${path}`];
    return route ? Response.json(route(call)) : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};
const renderTab = (sub: string[]) =>
  render(
    <AccessProvider principal={editor}>
      <ExperimentsTab app={app} days={30} sub={sub} reloadApp={() => {}} />
    </AccessProvider>,
  );

it("checks drafts and takes the split from the flag rollout", () => {
  const draft = blankDraft();
  expect(toInput(draft)).toEqual({ problem: "Give the experiment a name." });
  Object.assign(draft, { name: " Paywall ", key: "paywall", goal: "buy" });
  expect(toInput(draft)).toEqual({ problem: "Variant 2: enter its value." });
  draft.variants[1] = { name: "control", weight: "50" };
  expect(toInput(draft)).toEqual({ problem: "Each variant needs a different value." });
  draft.variants[1] = { name: "v2", weight: "50" };
  Object.assign(draft, { start: "2026-12-10T00:00", end: "2026-12-01T00:00" });
  expect(toInput(draft)).toEqual({ problem: "The planned end must be after the start." });
  Object.assign(draft, { end: "" });
  expect(toInput(draft)).toMatchObject({
    input: { name: "Paywall", control: "control", start: new Date("2026-12-10T00:00").getTime(), end: null, windowHours: null },
  });
  Object.assign(draft, {
    guardrails: { crashes: true, errors: false, refunds: false, latency: " app.start, screen.load,app.start " },
  });
  expect(toInput(draft)).toMatchObject({
    input: {
      guardrails: [{ type: "crashes" }, { type: "latency", name: "app.start" }, { type: "latency", name: "screen.load" }],
    },
  });
  const flag = { key: "paywall", type: "string" as const, defaultValue: "classic", enabled: true, rules: [] };
  expect(flagVariants({ ...flag, rollout: { percentage: 20, value: "v2" } })).toEqual([
    { name: "classic", weight: "80" },
    { name: "v2", weight: "20" },
  ]);
  expect(flagVariants({ ...flag, rollout: null })).toBeNull();
});

it("creates an experiment with the flag's split", async () => {
  const calls = serve({
    "GET /api/apps/app_1/flags": () => [
      {
        key: "paywall",
        type: "string",
        defaultValue: "classic",
        enabled: true,
        rules: [],
        rollout: { percentage: 30, value: "v2" },
      },
    ],
    "POST /api/apps/app_1/experiments/saved": (call) => ({ ...saved, ...call.body, id: "x2" }),
  });
  renderTab(["new"]);
  // Let the flags load before choosing one.
  await act(async () => {});
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Paywall" } });
  fireEvent.change(screen.getByLabelText("Flag key"), { target: { value: "paywall" } });
  fireEvent.change(screen.getByLabelText("Goal event"), { target: { value: "buy" } });
  expect((screen.getByLabelText("Variant 1") as HTMLInputElement).value).toBe("classic");
  await act(async () => {
    fireEvent.click(screen.getByText("Create experiment"));
  });
  const post = calls.find((c) => c.method === "POST");
  expect(post?.body).toMatchObject({
    key: "paywall",
    control: "classic",
    variants: [
      { name: "classic", weight: 70 },
      { name: "v2", weight: 30 },
    ],
    status: "draft",
  });
  expect(window.location.hash).toBe("#/apps/app_1/experiments/x2");
});

it("shows the split check, blocks the verdict on a mismatch and stops a running experiment", async () => {
  const calls = serve({
    "GET /api/apps/app_1/experiments/saved/x1": () => saved,
    "GET /api/apps/app_1/experiments/saved/x1/results": () => resultsOf({}),
    "PUT /api/apps/app_1/experiments/saved/x1": (call) => ({ ...saved, ...call.body, stoppedAt: 3 }),
  });
  renderTab(["x1"]);
  const verdict = await screen.findByTestId("verdict");
  expect(verdict.textContent).toContain("Traffic split mismatch");
  expect(verdict.textContent).toContain("cannot be trusted");
  const split = screen.getByTestId("split-check");
  expect(split.textContent).toContain("Sample ratio mismatch");
  expect(split.textContent).toContain("900");
  expect(split.textContent).toContain("55.6%");
  const variants = screen.getByTestId("variants");
  expect(variants.textContent).toContain("200 / 800");
  expect(variants.textContent).toContain("+15.00 [+12.00, +18.00]");
  // No better/worse column while the verdict is blocked.
  expect(within(variants).queryByRole("columnheader", { name: "Verdict" })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByText("Stop"));
  });
  expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ status: "stopped", key: "paywall", control: "control" });
  expect(await screen.findByText("Resume")).toBeTruthy();
});

it("explains a mature verdict and why an immature one waits", async () => {
  serve({
    "GET /api/apps/app_1/experiments/saved/x1": () => saved,
    "GET /api/apps/app_1/experiments/saved/x1/results": () =>
      resultsOf({ state: "better", reasons: [], winner: "v2", variants: { v2: "better" } }, { mismatch: false, pValue: 0.4 }),
  });
  renderTab(["x1"]);
  const verdict = await screen.findByTestId("verdict");
  expect(verdict.textContent).toContain("v2 converts better than control");
  // The badge is a translated status, never the raw API state.
  expect(within(verdict).getByText("Winner")).toBeTruthy();
  expect(within(screen.getByTestId("variants")).getByRole("columnheader", { name: "Verdict" })).toBeTruthy();
  expect(within(screen.getByTestId("variants")).getByRole("cell", { name: "better" })).toBeTruthy();
  cleanup();

  serve({
    "GET /api/apps/app_1/experiments/saved/x1": () => saved,
    "GET /api/apps/app_1/experiments/saved/x1/results": () =>
      resultsOf(
        { state: "collecting", reasons: ["few_users", "too_short"] },
        {
          mismatch: false,
          pValue: 0.4,
          variants: [
            { variant: "control", users: 40, expectedUsers: 45, expectedShare: 0.5, observedShare: 0.44 },
            { variant: "v2", users: 50, expectedUsers: 45, expectedShare: 0.5, observedShare: 0.56 },
          ],
        },
      ),
  });
  renderTab(["x1"]);
  const waiting = await screen.findByTestId("verdict");
  expect(waiting.textContent).toContain("Still collecting data");
  expect(within(waiting).getByText("Not yet")).toBeTruthy();
  expect(within(waiting).queryByText("collecting")).toBeNull();
  expect(waiting.textContent).toContain("Fewer than 100 exposed users in: control (40), v2 (50).");
  expect(waiting.textContent).toContain("of at least 7 days");
});

it("shows guardrails next to the conversion and flags a variant that crashes more", async () => {
  const guardrails: ExperimentResults["guardrails"] = [
    {
      type: "crashes",
      unit: "users",
      worse: ["v2"],
      variants: [
        {
          variant: "control",
          isControl: true,
          n: 500,
          count: 10,
          rate: 0.02,
          low: 0.011,
          high: 0.036,
          vsControl: null,
          worse: false,
          sessions: 900,
          crashedSessions: 10,
          sessionRate: 0.0111,
        },
        {
          variant: "v2",
          isControl: false,
          n: 500,
          count: 60,
          rate: 0.12,
          low: 0.094,
          high: 0.151,
          vsControl: { difference: 0.1, low: 0.07, high: 0.13, lowSample: false },
          worse: true,
          sessions: 880,
          crashedSessions: 60,
          sessionRate: 0.0682,
        },
      ],
    },
    {
      type: "latency",
      name: "app.start",
      unit: "users",
      threshold: 1150,
      worse: [],
      variants: [
        {
          variant: "control",
          isControl: true,
          n: 400,
          count: 80,
          rate: 0.2,
          low: 0.16,
          high: 0.24,
          vsControl: null,
          worse: false,
          measurements: 900,
          p75: 1150,
          p75Difference: null,
        },
        {
          variant: "v2",
          isControl: false,
          n: 410,
          count: 86,
          rate: 0.21,
          low: 0.17,
          high: 0.25,
          vsControl: { difference: 0.01, low: -0.04, high: 0.06, lowSample: false },
          worse: false,
          measurements: 920,
          p75: 1180,
          p75Difference: 30,
        },
      ],
    },
  ];
  serve({
    "GET /api/apps/app_1/experiments/saved/x1": () => saved,
    "GET /api/apps/app_1/experiments/saved/x1/results": () =>
      resultsOf(
        { state: "better", reasons: ["guardrail"], winner: "v2", variants: { v2: "better" } },
        { mismatch: false, pValue: 0.4 },
        guardrails,
      ),
  });
  renderTab(["x1"]);
  const verdict = await screen.findByTestId("verdict");
  expect(verdict.textContent).toContain("Significantly worse on a guardrail: v2 (Crash rate)");
  const crashes = screen.getByTestId("guardrail-crashes");
  expect(crashes.textContent).toContain("worse: v2");
  expect(crashes.textContent).toContain("12.0% [9.4%, 15.1%] · 60 / 500");
  expect(crashes.textContent).toContain("+10.00 [+7.00, +13.00]");
  expect(crashes.textContent).toContain("6.8% · 60 / 880");
  const latency = screen.getByTestId("guardrail-latency-app.start");
  expect(latency.textContent).toContain("Latency p75 of app.start");
  expect(latency.textContent).toContain("+30 ms");
  expect(latency.textContent).not.toContain("worse:");
});
