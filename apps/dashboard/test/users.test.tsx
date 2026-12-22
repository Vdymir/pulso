// @vitest-environment happy-dom
import { afterEach, expect, it, spyOn } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { App, UserTimeline } from "../src/api.ts";
import { badCondition, blankDraft, CohortEditor, definitionOf } from "../src/tabs/Cohorts.tsx";
import { sinceStart, stripPosition, userPath } from "../src/tabs/Sessions.tsx";
import { byDay, subscriptionText, UsersTab } from "../src/tabs/Users.tsx";

const DAY = 86_400_000;
const app = { id: "app_1", name: "Demo" } as unknown as App;

/** Answers by the end of the path; anything else is a 404. Records every POST body. */
const serve = (routes: Record<string, unknown>) => {
  const posts: { path: string; body: unknown }[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (init?.method === "POST") posts.push({ path, body: JSON.parse(String(init.body)) });
    const key = Object.keys(routes).find((end) => path.endsWith(end));
    return key ? Response.json(routes[key]) : Response.json({ error: "not found" }, { status: 404 });
  }) as unknown as typeof fetch);
  return posts;
};
const show = (sub: string[]) => render(<UsersTab app={app} days={30} sub={sub} reloadApp={() => {}} />);

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.location.hash = "";
});

const subscription = (over: Partial<UserTimeline["subscriptions"][number]>) => ({
  key: "s",
  productId: "pro_monthly",
  store: null,
  status: "active",
  periodType: null,
  expiresAt: Date.UTC(2027, 0, 15, 12),
  willRenew: true,
  billingIssue: false,
  lastPrice: 5,
  periodDays: 30,
  ...over,
});

it("says how a subscription stands, in words", () => {
  expect(subscriptionText(subscription({}))).toBe("Subscribed to pro_monthly, renews on Jan 15, 2027");
  expect(subscriptionText(subscription({ willRenew: false }))).toBe("Subscribed to pro_monthly, ends on Jan 15, 2027");
  expect(subscriptionText(subscription({ status: "trial" }))).toBe("On a trial of pro_monthly until Jan 15, 2027");
  expect(subscriptionText(subscription({ status: "billing_issue" }))).toBe("The last payment of pro_monthly failed");
  expect(subscriptionText(subscription({ status: "expired" }))).toBe("pro_monthly ended on Jan 15, 2027");
  // A status from a newer server is shown as it is.
  expect(subscriptionText(subscription({ status: "paused" }))).toBe("pro_monthly: paused");
});

it("groups rows by the day the reader sees", () => {
  const noon = new Date(2026, 11, 3, 12).getTime();
  const groups = byDay([{ ts: noon }, { ts: noon - 3_600_000 }, { ts: noon - DAY }]);
  expect(groups.map((g) => g.rows.length)).toEqual([2, 1]);
});

it("places sessions along 30 days and tells the time since the start", () => {
  const now = 100 * DAY;
  expect(stripPosition(now, now)).toBe(1);
  expect(stripPosition(now - 15 * DAY, now)).toBe(0.5);
  expect(stripPosition(now - 31 * DAY, now)).toBeNull();
  expect([0, 5_900, 760_000, 3_723_000].map(sinceStart)).toEqual(["0:00", "0:05", "12:40", "1:02:03"]);
});

it("lists the people seen last and leads to each one", async () => {
  const posts = serve({
    "/cohorts/preview": {
      size: 12,
      population: 12,
      members: [{ userKey: "ana", firstSeen: 1, lastSeen: Date.now(), sessions: 2 }],
      nextCursor: null,
      computedAt: 1,
    },
    "/cohorts": [],
  });
  show([]);
  expect((await screen.findByRole("link", { name: "ana" })).getAttribute("href")).toBe("#/apps/app_1/users/ana");
  expect(screen.getByText("12 users in the last 30 days, the latest first")).toBeTruthy();
  expect(posts).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Find a user by ID"), { target: { value: " a/b " } });
  fireEvent.click(screen.getByRole("button", { name: "Open user" }));
  expect(window.location.hash).toBe("#/apps/app_1/users/a%2Fb");
});

it("keeps the search when the list of people cannot load", async () => {
  serve({ "/cohorts": [] });
  show([]);
  expect(await screen.findByText(/Find a user to see their sessions/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("opens the cohorts tab without hiding a user whose ID is cohorts", async () => {
  expect(userPath("app_1", "cohorts")).toBe("/apps/app_1/users/cohorts/sessions");
  expect(userPath("app_1", "ana")).toBe("/apps/app_1/users/ana");
  serve({ "/cohorts": [] });
  show(["cohorts"]);
  expect(screen.getByRole("link", { name: "Cohorts" }).getAttribute("aria-current")).toBe("page");
  expect(await screen.findByText("No cohorts yet.")).toBeTruthy();
});

it("says when nothing is known about an ID and offers to correct it", async () => {
  serve({
    "/users/anna": {
      userKey: "anna",
      traits: {},
      summary: { sessions: 0, first_seen: null, last_seen: null, crashes: null, platforms: null, versions: null, ltv: 0 },
      subscriptions: [],
      timeline: [],
    },
  });
  show(["anna"]);
  expect(await screen.findByText(/Pulso has nothing with this ID/)).toBeTruthy();
  expect(screen.getByDisplayValue("anna")).toBeTruthy();
});

it("counts a cohort while it is written and points at the condition that is wrong", async () => {
  const draft = blankDraft();
  expect(definitionOf(draft)).toBeNull();
  expect(badCondition(draft)).toBe(0);
  const done = { ...draft, conditions: [{ ...draft.conditions[0]!, name: "purchase" }] };
  // A name is not needed to count.
  expect(definitionOf(done)?.conditions).toHaveLength(1);
  expect(badCondition({ ...done, conditions: [...done.conditions, draft.conditions[0]!] })).toBe(1);

  const posts = serve({ "/cohorts/preview": { size: 3, population: 12, members: [], nextCursor: null, computedAt: 1 } });
  render(<CohortEditor appId="app_1" cohort={null} />);
  const form = screen.getByRole("form", { name: "New cohort" });
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Buyers" } });
  fireEvent.click(within(form).getByRole("button", { name: "Preview" }));
  expect(document.activeElement).toBe(within(form).getByLabelText("Condition 1 · Event name"));
  expect(posts).toHaveLength(0);
  fireEvent.change(within(form).getByLabelText("Condition 1 · Event name"), { target: { value: "purchase" } });
  expect(await within(form).findByText("3 of 12 active users (25.0%)", {}, { timeout: 3000 })).toBeTruthy();
  expect(posts).toHaveLength(1);
});
