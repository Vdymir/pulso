// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppInfo, Issue, IssueDetail, Principal } from "../src/api.ts";
// Load AppView first: it imports every tab, and Errors imports UserLink back from it.
import "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { ErrorsTab, issueVerdict, stackBlocks, stackLines } from "../src/tabs/Errors.tsx";
import type { Release, ReleaseHealth } from "../src/tabs/Releases.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 21, 12);
const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} } as AppInfo;

// ───────── Stack traces ─────────

it("tells the app's frames from library ones on every platform", () => {
  const kinds = (stack: string) => stackLines(stack).map((l) => l.kind);
  expect(
    kinds(
      "TypeError: boom\n    at useChart (app/hooks/useChart.ts:78:32)\n    at commitRoot (node_modules/react-dom/index.js:1:1)\n    at new Promise (<anonymous>)",
    ),
  ).toEqual(["text", "own", "library", "library"]);
  expect(kinds("render@index.bundle:1:20\nforEach@[native code]")).toEqual(["own", "library"]);
  expect(kinds("at com.demo.shop.Cart.total(Cart.kt:12)\nat android.os.Looper.loop(Looper.java:288)")).toEqual([
    "own",
    "library",
  ]);
  expect(
    kinds("at Shop + 0x1f4 {00000000-0000-0000-0000-000000000000}\nat UIKitCore + 0x10 {00000000-0000-0000-0000-000000000000}"),
  ).toEqual(["own", "library"]);
  expect(kinds("at Cart.total() (Cart.swift:12) in Shop\nat -[UIView layout] in UIKitCore")).toEqual(["own", "library"]);
  expect(kinds("at libshop.so + 0x10 {aabbccdd}\nat libc.so + 0x10 {aabbccdd}")).toEqual(["own", "library"]);
  expect(
    kinds(
      "#0      Cart.total (package:shop/cart.dart:12:3)\n#1      State.build (package:flutter/src/widgets/framework.dart:1:1)",
    ),
  ).toEqual(["own", "library"]);
});

it("finds what ran in a frame and keeps the line as it was sent", () => {
  const [v8, swift, dart, jsc, bare] = stackLines(
    [
      "    at useChart (app/useChart.ts:78:32)",
      "at Cart.total() (Cart.swift:12) in Shop",
      "#00 checkout (/src/checkout.c:9)",
      "render@index.bundle:1:20",
      "at app/useChart.ts:78:32",
    ].join("\n"),
  );
  expect(v8).toEqual({ text: "at useChart (app/useChart.ts:78:32)", name: "useChart", kind: "own" });
  expect([swift?.name, dart?.name, jsc?.name, bare?.name]).toEqual(["Cart.total()", "checkout", "render", undefined]);
});

it("folds more than three library frames in a row, unless there is nothing else to read", () => {
  const own = "at pay (app/pay.ts:1:1)";
  const library = "at run (node_modules/x/index.js:1:1)";
  const blocks = stackBlocks(stackLines([own, ...Array(4).fill(library), own, ...Array(3).fill(library)].join("\n")));
  expect(blocks.map((b) => [b.lines.length, b.fold])).toEqual([
    [1, false],
    [4, true],
    [1, false],
    [3, false],
  ]);
  expect(stackBlocks(stackLines(Array(9).fill(library).join("\n"))).map((b) => b.fold)).toEqual([false]);
});

// ───────── Verdict ─────────

const issue = (over: Partial<IssueDetail["issue"]> = {}): IssueDetail["issue"] => ({
  id: "i1",
  type: "RangeError",
  message: "Too deep",
  culprit: "at draw (app/draw.ts)",
  status: "open",
  first_seen: now - 35 * DAY,
  last_seen: now - 14 * DAY,
  count: 162,
  fatal_count: 162,
  first_release: "3.2.0",
  last_release: "3.2.0",
  ...over,
});
const health = (...releases: [version: string, daysAgo: number, sessions?: number][]): ReleaseHealth =>
  ({
    platforms: [
      {
        platform: "ios",
        releases: releases.map(([version, daysAgo, sessions = 100]) => ({
          version,
          sessions,
          firstSeen: now - daysAgo * DAY,
        })) as Release[],
      },
    ],
  }) as ReleaseHealth;
const seen = (over: Partial<IssueDetail["issue"]>, versions: string[]) => ({
  issue: issue(over),
  versions: versions.map((value) => ({ value, events: 1 })),
  platforms: [{ value: "ios", events: 1 }],
});

it("says that an issue never happened on the latest release only when every version is known", () => {
  const releases = health(["3.2.1", 18], ["3.2.0", 35]);
  const verdict = issueVerdict(seen({}, ["3.2.0"]), releases, now);
  expect(verdict.level).toBe("quiet");
  expect(`${verdict.lead} ${verdict.text}`).toBe(
    "Only on 3.2.0. It has not happened on 3.2.1, your latest release. It was last seen 14 days ago. If it comes back after you resolve it, Pulso marks it as a regression.",
  );
  // Events without a version, a full list of ten and missing release data all leave room for doubt.
  const ten = Array.from({ length: 10 }, (_, i) => `3.1.${i}`);
  for (const [versions, known] of [
    [["3.2.0", "unknown"], releases],
    [ten, releases],
    [["3.2.0"], null],
  ] as const) {
    const unsure = issueVerdict(seen({}, [...versions]), known, now);
    expect(`${unsure.lead} ${unsure.text}`).not.toContain("not happened");
  }
  // Too few sessions to call it the latest release.
  expect(issueVerdict(seen({}, ["3.2.0"]), health(["3.2.1", 1, 5], ["3.2.0", 35]), now).lead).toBe(
    "Only on 3.2.0, your latest release.",
  );
});

it("puts what needs a person first", () => {
  const at = (over: Partial<IssueDetail["issue"]>) => issueVerdict(seen(over, ["3.2.0"]), null, now);
  expect(at({ last_seen: now - DAY })).toMatchObject({ level: "act", lead: "It is closing the app." });
  expect(at({ last_seen: now - DAY, fatal_count: 0 })).toMatchObject({ level: "watch" });
  expect(at({ status: "regressed" })).toMatchObject({ level: "act", word: "Regressed" });
  expect(at({ status: "resolved" })).toMatchObject({ level: "ok", word: "Resolved" });
  expect(at({ status: "ignored", last_seen: now })).toMatchObject({ level: "quiet", word: "Ignored" });
});

// ───────── Screens ─────────

const day = (back: number) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const listed = (over: Partial<Issue>): Issue => ({
  id: "i1",
  type: "TypeError",
  message: "x is undefined",
  culprit: null,
  status: "open",
  first_seen: 0,
  last_seen: Date.now(),
  total: 1,
  fatal_count: 0,
  first_release: "1.0.0",
  last_release: "1.0.0",
  events: 3,
  users: 2,
  fatal: 0,
  ...over,
});
/** Answers by the last part of the path. Everything else, and every method in `failing`, answers a 500. */
const serve = (answers: Record<string, unknown>, failing?: string) => {
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(url), "http://localhost");
    calls.push({ path: pathname, method: init.method ?? "GET", body: init.body && JSON.parse(String(init.body)) });
    const answer = init.method === failing && failing ? undefined : answers[pathname.split("/").at(-1) as string];
    return answer === undefined ? Response.json({ message: "nope" }, { status: 500 }) : Response.json(answer);
  });
  return calls;
};

it("groups open issues by whether they still happen and keeps closed ones apart", async () => {
  serve({
    issues: [
      listed({ id: "a", type: "NowError" }),
      listed({ id: "b", type: "QuietError", last_seen: Date.now() - 8 * DAY }),
      listed({ id: "c", type: "FixedError", status: "resolved" }),
    ],
    "payer-alerts": [{ id: "a", type: "NowError", users: 1, buyers: 1, activeSubscribers: 7, events: 2, identifiedEvents: 1 }],
  });
  render(<ErrorsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  const group = async (name: string) => (await screen.findByRole("heading", { name })).parentElement as HTMLElement;
  expect(within(await group("Happening now")).getAllByRole("row")).toHaveLength(2);
  expect(within(await group("Quiet for 7 days or more")).getByText("QuietError")).toBeTruthy();
  expect(within(await group("Resolved or ignored")).getByText("FixedError")).toBeTruthy();
  // Only the issue of the alert has a known number of subscribers: the others show no figure, not a zero.
  await waitFor(() => expect(screen.getAllByText("Active subscribers").length).toBe(3));
  expect(within(await group("Happening now")).getByText("7")).toBeTruthy();
  expect(within(await group("Quiet for 7 days or more")).getByText("—")).toBeTruthy();
  // The alert is in the table, so it is not repeated under it.
  expect(screen.queryByText(/outside this list/)).toBeNull();
  // The chart failed on its own and offers a retry. The list stays.
  expect(within(await screen.findByRole("alert")).getByRole("button", { name: "Retry" })).toBeTruthy();
});

const detail: IssueDetail = {
  issue: issue({ last_seen: Date.now() - 14 * DAY }),
  latest: null,
  releases: [],
  daily: [
    { day: day(1), events: 90, users: 80 },
    { day: day(0), events: 40, users: 39 },
  ],
  versions: [{ value: "3.2.0", events: 162 }],
  platforms: [{ value: "ios", events: 162 }],
  users: 144,
  payingUsers: 3,
  activeSubscribers: 11,
  identifiedShare: 1,
};
const editor = { permissions: ["read", "write"], role: "editor", appIds: null } as unknown as Principal;
const showDetail = () =>
  render(
    <AccessProvider principal={editor}>
      <ErrorsTab app={app} days={2} sub={["i1"]} reloadApp={() => {}} />
    </AccessProvider>,
  );

it("names the period of every figure, and shows the all-time one when the period's is unknown", async () => {
  serve({ i1: detail, issues: [listed({ id: "i1", users: 119, fatal: 130 })] });
  showDetail();
  const users = (await screen.findByText("Users, 2 days")).parentElement as HTMLElement;
  expect(users.textContent).toContain("119");
  expect(users.textContent).toContain("144 since first seen");
  // Every event is fatal, so the crashes of the period are its events.
  expect(screen.getByText("Crashes, 2 days").parentElement?.textContent).toContain("130");
  // The subscriber alerts failed: only the total is known, and it says so.
  const subscribers = screen.getByText("Active subscribers").parentElement as HTMLElement;
  expect(subscribers.textContent).toBe("Active subscribers11 since first seen");
});

it("resolves an issue", async () => {
  const calls = serve({ i1: detail });
  showDetail();
  fireEvent.click(await screen.findByRole("button", { name: "Resolve" }));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PATCH")).toEqual({
      path: "/api/apps/demo/issues/i1",
      method: "PATCH",
      body: { status: "resolved" },
    }),
  );
});

it("says when the status could not change, and keeps the page", async () => {
  serve({ i1: detail }, "PATCH");
  showDetail();
  fireEvent.click(await screen.findByRole("button", { name: "Ignore" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The status did not change: nope");
  expect(screen.getByRole("heading", { name: "RangeError" })).toBeTruthy();
});

it("downloads the diagnostic with only read access, and says when it fails", async () => {
  const calls = serve({ i1: detail, diagnostic: { version: 1 } });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  const view = render(<ErrorsTab app={app} days={2} sub={["i1"]} reloadApp={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download diagnostic (JSON)" }));
  expect(await screen.findByText(/Check the file before you share it/)).toBeTruthy();
  expect(calls.at(-1)).toMatchObject({ path: "/api/apps/demo/issues/i1/diagnostic", method: "GET" });
  view.unmount();

  serve({ i1: detail });
  render(<ErrorsTab app={app} days={2} sub={["i1"]} reloadApp={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download diagnostic (JSON)" }));
  expect(await screen.findByText(/The diagnostic could not be downloaded: nope/)).toBeTruthy();
  expect(screen.queryByText(/Check the file before you share it/)).toBeNull();
});

it("hides the actions from people who can only read", async () => {
  serve({ i1: detail });
  render(<ErrorsTab app={app} days={2} sub={["i1"]} reloadApp={() => {}} />);
  await screen.findByRole("heading", { name: "RangeError" });
  expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
});
