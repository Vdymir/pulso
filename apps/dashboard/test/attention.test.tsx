// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import type { Issue } from "../src/api.ts";
import { type AttentionSources, attention, portfolioAttention, type PortfolioIncident } from "../src/attention.ts";
import { Attention } from "../src/attention.tsx";
import type { Release, ReleaseHealth } from "../src/tabs/Releases.tsx";

afterEach(cleanup);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 21, 12);

const issue = (over: Partial<Issue> = {}): Issue => ({
  id: "i1",
  type: "TypeError",
  message: "boom",
  culprit: null,
  status: "open",
  first_seen: NOW - 20 * DAY,
  last_seen: NOW - 3 * HOUR,
  total: 40,
  fatal_count: 0,
  first_release: "3.2.0",
  last_release: "3.2.1",
  events: 40,
  users: 12,
  fatal: 0,
  ...over,
});
const payer = (id: string, activeSubscribers: number) => ({ id, type: "TypeError", users: 0, activeSubscribers });

const release = (over: Partial<Release> = {}): Release => ({
  version: "3.2.1",
  firstSeen: NOW - 5 * DAY,
  lastSeen: NOW,
  sessions: 1000,
  users: 400,
  crashedSessions: 0,
  crashedUsers: 0,
  crashFreeSessions: 1,
  crashFreeUsers: 1,
  adoption: 1,
  latestUsers: 400,
  errors: 0,
  fatal: { linked: 0, unlinked: 0, unlinkedUsers: 0 },
  newIssues: 0,
  buyers: { users: 0, affected: 0 },
  comparison: { baseline: "3.2.0", verdict: "stable" as Release["comparison"]["verdict"], sessionsDelta: 0, usersDelta: 0 },
  ...over,
});
/** A release in which `crashed` of 1,000 sessions crashed. */
const crashing = (crashed: number, over: Partial<Release> = {}) =>
  release({ crashedSessions: crashed, crashFreeSessions: 1 - crashed / 1000, ...over });
const health = (platforms: Record<string, Release[]>) =>
  ({ platforms: Object.entries(platforms).map(([platform, releases]) => ({ platform, releases })) }) as unknown as ReleaseHealth;

const rows = (sources: AttentionSources) =>
  attention(sources, { id: "demo" }, 30, NOW).map((i) => [i.level, i.title, i.action, i.href]);

it("asks to act on an alert rule that is firing", () => {
  const rule = { id: "r1", name: "Crash spike", lastFiredAt: NOW - HOUR };
  expect(rows({ alerts: [{ ...rule, state: "firing" }] })).toEqual([
    ["act", "Crash spike is triggered", "See alert", "#/apps/demo/alerts"],
  ]);
  expect(rows({ alerts: [{ ...rule, state: "ok" }] as AttentionSources["alerts"] })).toEqual([]);
});

it("asks to act on an issue that came back", () => {
  expect(rows({ issues: [issue({ status: "regressed" })] })).toEqual([
    ["act", "TypeError is back after being resolved", "Open issue", "#/apps/demo/errors/i1"],
  ]);
});

it("asks to act on a crash seen in the last 48 hours, and not on an older one", () => {
  expect(rows({ issues: [issue({ fatal: 5, last_seen: NOW - 48 * HOUR })] })).toEqual([
    ["act", "TypeError is closing the app", "Open issue", "#/apps/demo/errors/i1"],
  ]);
  expect(rows({ issues: [issue({ fatal: 5, last_seen: NOW - 49 * HOUR })] })).toEqual([]);
});

it("asks to act when the latest release is under 98% crash-free or regressed", () => {
  const worse = { baseline: "3.2.0", verdict: "regressed" as const, sessionsDelta: -0.01, usersDelta: 0 };
  const expected = [["act", "3.2.1 is less stable than 3.2.0", "See release", "#/apps/demo/releases"]];
  expect(rows({ releases: health({ ios: [crashing(21, { comparison: { ...worse, verdict: "stable" as never } })] }) })).toEqual(
    expected,
  );
  expect(rows({ releases: health({ ios: [crashing(1, { comparison: worse })] }) })).toEqual(expected);
});

it("watches a latest release between 98% and 99.5%", () => {
  expect(rows({ releases: health({ ios: [crashing(11)] }) })).toEqual([
    ["watch", "3.2.1 is at 98.9% crash-free", "See release", "#/apps/demo/releases"],
  ]);
  expect(rows({ releases: health({ ios: [crashing(5)] }) })).toEqual([]);
});

it("takes the newest release with enough sessions as the latest", () => {
  const old = crashing(50, { version: "3.2.0", firstSeen: NOW - 40 * DAY });
  const barely = crashing(500, { version: "3.3.0", firstSeen: NOW - HOUR, sessions: 29 });
  expect(rows({ releases: health({ ios: [barely, old, release()] }) })).toEqual([]);
});

it("names the platform only when platforms differ", () => {
  const titles = (h: ReleaseHealth) => rows({ releases: h }).map((r) => r[1]);
  expect(titles(health({ ios: [crashing(11)], android: [crashing(11)] }))).toEqual(["3.2.1 is at 98.9% crash-free"]);
  expect(titles(health({ ios: [crashing(11)], android: [release()] }))).toEqual(["3.2.1 on iOS is at 98.9% crash-free"]);
});

it("watches an issue that reaches active subscribers", () => {
  expect(rows({ issues: [issue()], payers: [payer("i1", 27)] })).toEqual([
    ["watch", "TypeError is reaching 27 active subscribers", "Open issue", "#/apps/demo/errors/i1"],
  ]);
  expect(rows({ issues: [issue()], payers: [payer("i1", 0)] })).toEqual([]);
  // Without revenue nobody can count subscribers, so the issue is worth watching for its users.
  expect(rows({ issues: [issue()], payers: "unused" }).map(([level]) => level)).toEqual(["watch"]);
});

it("watches revenue at risk and says why", () => {
  const revenue = { atRiskMrr: 73.19, billingIssues: 1, cancelledButActive: 6 };
  const [item] = attention({ revenue }, { id: "demo" }, 30, NOW);
  expect(item).toMatchObject({ level: "watch", title: "$73.19 of MRR is at risk", href: "#/apps/demo/revenue" });
  expect(item?.facts).toBe("1 subscription has billing issues and 6 are canceled but still active.");
  expect(rows({ revenue: { ...revenue, atRiskMrr: 0 } })).toEqual([]);
});

it("calls an open issue quiet after 7 days, but not a resolved one", () => {
  const stopped = issue({ fatal: 130, last_seen: NOW - 14 * DAY });
  expect(rows({ issues: [stopped], payers: [payer("i1", 9)] })).toEqual([
    ["quiet", "TypeError stopped 14 days ago", "Review issue", "#/apps/demo/errors/i1"],
  ]);
  expect(rows({ issues: [{ ...stopped, status: "resolved" }] })).toEqual([]);
});

it("puts the worst first and keeps one row per issue", () => {
  const items = attention(
    {
      alerts: [{ id: "r1", name: "Crash spike", state: "firing", lastFiredAt: null }],
      issues: [
        issue({ id: "quiet", last_seen: NOW - 9 * DAY }),
        issue({ id: "few" }),
        issue({ id: "many" }),
        issue({ id: "many-users", users: 90 }),
        issue({ id: "back", status: "regressed", fatal: 3 }),
      ],
      payers: [payer("few", 2), payer("many", 20), payer("many-users", 2), payer("back", 1)],
      releases: health({ ios: [crashing(30)] }),
      revenue: { atRiskMrr: 10, billingIssues: 1, cancelledButActive: 0 },
    },
    { id: "demo" },
    30,
    NOW,
  );
  expect(items.map((i) => i.id)).toEqual([
    "alert-r1",
    "issue-back",
    "release-all-3.2.1",
    "issue-many",
    "issue-many-users",
    "issue-few",
    "revenue-at-risk",
    "issue-quiet",
  ]);
});

it("runs only the rules whose data arrived", () => {
  expect(rows({})).toEqual([]);
  expect(rows({ alerts: null, issues: null, payers: null, releases: null, revenue: null })).toEqual([]);
});

it("names the app in every portfolio title", () => {
  const incident = (over: Partial<PortfolioIncident>): PortfolioIncident => ({
    appId: "a1",
    appName: "FitTrack",
    id: "i1",
    type: "NetworkError",
    status: "open",
    users: 202,
    fatal: 0,
    events: 236,
    lastSeen: NOW - HOUR,
    ...over,
  });
  const items = portfolioAttention(
    [
      incident({ id: "q", type: "RangeError", lastSeen: NOW - 14 * DAY }),
      incident({}),
      incident({ id: "c", type: "Crash", fatal: 2 }),
      incident({ id: "r", type: "Old", status: "regressed" }),
    ],
    30,
    NOW,
  );
  expect(items.map((i) => [i.level, i.title])).toEqual([
    ["act", "Crash is closing FitTrack"],
    ["act", "Old is back in FitTrack after being resolved"],
    ["watch", "NetworkError affects 202 users in FitTrack"],
    ["quiet", "RangeError in FitTrack stopped 14 days ago"],
  ]);
  expect(items[2]?.href).toBe("#/apps/a1/errors/i1");
});

it("shows at most five rows, each with a link that says what it opens", () => {
  const issues = Array.from({ length: 7 }, (_, i) => issue({ id: `i${i}`, type: `Error${i}`, status: "regressed" }));
  render(<Attention items={attention({ issues }, { id: "demo" }, 30, NOW)} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  const [first] = screen.getAllByRole("listitem");
  expect(
    within(first as HTMLElement).getByRole("link", { name: "Open issue: Error0 is back after being resolved" }),
  ).toBeTruthy();
});

it("only says that all is well when everything could be checked", () => {
  const { rerender } = render(<Attention items={[]} pending />);
  expect(screen.queryByText(/Nothing/)).toBeNull();
  rerender(<Attention items={[]} />);
  expect(screen.getByText("Nothing needs you right now. Checked just now.")).toBeTruthy();
  rerender(<Attention items={[]} incomplete />);
  expect(screen.getByText("Nothing stands out in what could be checked.")).toBeTruthy();
});
