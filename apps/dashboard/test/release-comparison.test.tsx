// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { AppInfo, Compared, ComparisonRequest, ReleaseComparison, ReleaseOption } from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { defaultPair } from "../src/tabs/releases/draft.ts";
import { ReleaseViews } from "../src/tabs/releases/ReleaseViews.tsx";

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 1);
const option = (value: string, users: number, first: number, last = 30): ReleaseOption => ({
  value,
  users,
  firstSeen: START + first * DAY,
  lastSeen: START + last * DAY,
});
const NONE = {
  appVersion: [],
  buildNumber: [],
  updateId: [],
  releaseId: [],
  deploymentId: [],
  environment: [],
  channel: [],
  runtimeVersion: [],
};
const OPTIONS = {
  platforms: [
    { ...NONE, platform: "android", appVersion: [option("2.0.0", 9000, 0)] },
    {
      ...NONE,
      platform: "ios",
      appVersion: [option("2.1.0", 400, 20), option("2.0.0", 5000, 0), option("1.9.0", 90, 0)],
      updateId: [option("upd-b", 300, 22), option("upd-a", 900, 2)],
      environment: [option("production", 5000, 0)],
    },
  ],
};

const estimate = (value: number, by = 0.01) => ({ value, low: value - by, high: value + by });
const compared = (next: Partial<Compared> = {}): Compared => ({
  baseline: estimate(0.02),
  candidate: estimate(0.05),
  difference: { value: 0.03, low: 0.012, high: 0.048 },
  change: 1.5,
  result: "worse",
  reason: null,
  ...next,
});
const lacking = (reason: Compared["reason"]) => compared({ difference: null, change: null, result: "insufficient", reason });
const people = { users: { baseline: 1000, candidate: 400 }, count: { baseline: 20, candidate: 20 } };
const none = { baseline: 0, candidate: 0 };
const latency = (p50: Compared, p95: Compared) => ({
  users: people.users,
  samples: { baseline: 3000, candidate: 900 },
  p50,
  p95,
});
const quick = compared({
  baseline: estimate(800, 20),
  candidate: estimate(600, 30),
  difference: { value: -200, low: -240, high: -160 },
  change: -0.25,
  result: "better",
});

const side = (selector: object, next = {}) => ({
  selector,
  window: { from: START + 20 * DAY, to: START + 30 * DAY },
  firstSeen: START,
  lastSeen: START + 30 * DAY,
  users: 1000,
  newUsers: 40,
  sessions: 2400,
  observedShare: 0.7,
  updates: 1,
  offered: null,
  ...next,
});
const answer = (): ReleaseComparison => ({
  platform: "ios",
  mode: "concurrent",
  followUpHours: 24,
  thresholds: { minUsers: 100, minMeasuredUsers: 30, minChange: 0.05 },
  sides: {
    baseline: side({ appVersion: "2.0.0" }),
    candidate: side({ appVersion: "2.1.0" }, { users: 400, observedShare: 0.28 }),
  },
  coverage: { total: 9000, compared: 7000, unknown: 300, withoutUser: 12, sharedUsers: 130 },
  notes: ["shared_users", "from_a_newer_server"],
  metrics: {
    crashes: {
      ...people,
      ...compared(),
      sessions: {
        baseline: { total: 2400, crashed: 24, mixed: 0, rate: 0.01 },
        candidate: { total: 900, crashed: 18, mixed: 3, rate: 0.02 },
      },
      detached: { baseline: { reports: 2, users: 2 }, candidate: { reports: 1, users: 1 } },
      unplaced: 4,
    },
    errors: { ...people, ...compared({ result: "no_clear_difference" }), reports: { baseline: 30, candidate: 30 } },
    outside: none,
    startup: { ...latency(quick, lacking("wide_tail")), source: "process", leftOut: 0, sampled: false },
    screens: { rows: [{ screen: "Home", ...latency(quick, quick) }], omitted: 2, sampled: false },
    http: {
      rows: [
        {
          method: "GET",
          host: "api.example.invalid",
          path: "/v1/plans",
          ...latency(quick, quick),
          failureRate: { baseline: 0.01, candidate: 0.2 },
        },
      ],
      omitted: 0,
      sampled: false,
    },
    purchases: { ...people, ...lacking("follow_up"), waiting: { baseline: 5, candidate: 60 }, unattributed: 3, withoutUser: 1 },
    conversion: null,
    activation: null,
    funnel: null,
  },
});

let options: unknown;
let reply: () => Response;
let asked: ComparisonRequest[];
let paths: string[];
beforeEach(() => {
  options = OPTIONS;
  reply = () => Response.json(answer());
  asked = [];
  paths = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    paths.push(path);
    const { pathname } = new URL(path, "http://localhost");
    if (pathname.endsWith("/release-comparison/options")) return Response.json(options);
    if (pathname.endsWith("/events")) return Response.json({ track: [{ name: "paywall" }, { name: "buy" }], screen: [] });
    if (pathname.endsWith("/release-comparison")) {
      asked.push(JSON.parse(String(init.body)) as ComparisonRequest);
      return reply();
    }
    return Response.json({ error: "not found" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  forgetReports();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const open = (app: Partial<AppInfo> = {}) =>
  render(<ReleaseViews app={{ id: "app_1", ...app } as AppInfo} days={30} sub={["compare"]} reloadApp={() => {}} />);
const section = async (name: string) => within((await screen.findByRole("heading", { name })).closest("section")!);
const row = (table: ReturnType<typeof within>, text: string) => table.getAllByText(text)[0]!.closest("tr")!.textContent;
const choose = (name: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const compare = () => fireEvent.click(screen.getByRole("button", { name: "Compare" }));

it("compares the newest release with the most used one while both were in use", async () => {
  open();
  const who = await section("Who was compared");
  // Android has more people but a single release.
  expect(asked).toEqual([
    {
      platform: "ios",
      baseline: { appVersion: "2.0.0" },
      candidate: { appVersion: "2.1.0" },
      window: { mode: "concurrent", days: 30 },
      segment: { users: "all" },
      followUpHours: 24,
    },
  ]);
  expect(row(who, "2.1.0")).toContain("28.0%");
  expect(who.getByText(/300 do not say enough/)).toBeTruthy();
  expect(who.getByText(/ran both releases \(130\)/)).toBeTruthy();
  expect(who.queryByText(/newer_server/)).toBeNull();
  expect(screen.getByText(/not what caused it/)).toBeTruthy();
  expect(defaultPair([])).toEqual({ baseline: "", candidate: "" });
});

it("shows each figure with its sample, its interval and what is missing", async () => {
  open();
  const stability = await section("Stability");
  expect(row(stability, "People with a crash")).toContain("20 of 1,000");
  expect(row(stability, "People with a crash")).toContain("+1.2 pp to +4.8 pp");
  expect(row(stability, "People with a crash")).toContain("Worse");
  expect(row(stability, "People with another error")).toContain("No clear difference");
  expect(stability.getByText(/Crash reports without a session: 2 vs 1, and 4/)).toBeTruthy();
  const speed = await section("Speed");
  expect(row(speed, "App start")).toContain("−200 ms");
  expect(speed.getByText("too few slow measurements")).toBeTruthy();
  expect(row(speed, "GET api.example.invalid/v1/plans")).toContain("20.0% failed");
  expect(speed.getByText(/Not shown: 2/)).toBeTruthy();
  const purchases = await section("Purchases");
  expect(purchases.getByText("Not enough evidence")).toBeTruthy();
  expect(purchases.getByText(/too soon: 24 h/)).toBeTruthy();
  expect(purchases.getByText(/65 people are not counted yet/)).toBeTruthy();
});

it("asks for other releases, dates, people and events only with the button", async () => {
  open();
  await section("Stability");
  choose("Compare by", "updateId");
  choose("People", "returning");
  choose("Environment", "production");
  choose("Conversion", "buy");
  fireEvent.click(screen.getByRole("button", { name: "Add a funnel" }));
  // An unfinished funnel is not asked for.
  expect((screen.getByRole("button", { name: "Compare" }) as HTMLButtonElement).disabled).toBe(true);
  choose("Funnel step 1", "paywall");
  choose("Funnel step 2", "buy");
  expect(screen.getByText("The result below is from before these changes.")).toBeTruthy();
  expect(asked).toHaveLength(1);
  compare();
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1]).toEqual({
    platform: "ios",
    baseline: { updateId: "upd-a" },
    candidate: { updateId: "upd-b" },
    window: { mode: "concurrent", days: 30 },
    segment: { environment: "production", users: "returning" },
    followUpHours: 24,
    conversion: "buy",
    funnel: { steps: ["paywall", "buy"], windowHours: 24 },
  });
  choose("Dates", "historical");
  await waitFor(() => expect(paths.some((path) => path.endsWith("options?days=365"))).toBe(true));
  const own = within(screen.getByRole("group", { name: "Baseline, UTC days" }));
  fireEvent.change(own.getByLabelText("To"), { target: { value: "2026-11-10" } });
  compare();
  await waitFor(() => expect(asked).toHaveLength(3));
  expect(asked[2]?.window).toEqual({
    mode: "historical",
    baseline: { from: "2026-11-03", to: "2026-11-10" },
    candidate: { from: "2026-11-23", to: "2026-12-01" },
  });
});

it("does not compare a release with itself, and says when there is nothing to compare", async () => {
  open();
  await section("Stability");
  choose("Candidate", "2.0.0");
  expect(screen.getByText("Choose two different releases.")).toBeTruthy();
  cleanup();
  options = { platforms: [] };
  asked = [];
  open({ id: "app_2" });
  expect(await screen.findByText("Nothing to compare yet")).toBeTruthy();
  expect(asked).toEqual([]);
});

it("explains releases that never coincided instead of showing figures", async () => {
  reply = () => Response.json({ ...answer(), notes: ["no_overlap"], metrics: null });
  open();
  expect(await screen.findByText(/never seen at the same time in this period/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Stability" })).toBeNull();
});

it("hides what the app does not use and retries a failed answer", async () => {
  reply = () => Response.json({ error: "Invalid release comparison" }, { status: 400 });
  open({ modules: ["errors", "analytics"] });
  expect((await screen.findByRole("alert")).textContent).toContain("Check the two releases");
  reply = () => Response.json(answer());
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await section("Stability");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Speed" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Purchases" })).toBeNull();
});
