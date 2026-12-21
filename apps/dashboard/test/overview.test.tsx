// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppInfo, Overview } from "../src/api.ts";
import { OverviewTab } from "../src/tabs/Overview.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} } as AppInfo;
const overview = (days: number, users: number): Overview => ({
  kpis: {
    activeUsers: users,
    dau: 0,
    wau: 0,
    mau: 0,
    newUsers: 0,
    sessions: users,
    avgSessionSec: null,
    crashFreeSessions: null,
    crashFreeUsers: null,
    errors: 0,
    fatalErrors: 0,
    openIssues: 0,
    newFeedback: 0,
    netRevenue: 0,
    mrr: null,
    activeSubscriptions: 0,
    arpu: null,
  },
  daily: Array.from({ length: days }, (_, i) => ({
    day: new Date(Date.now() - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10),
    users,
    sessions: users,
    crashed: 0,
    newUsers: 0,
    errors: 0,
    revenue: 0,
  })),
  topEvents: [],
  topScreens: [],
  platforms: [],
  versions: [],
});
/** Answers `/overview` with that many users per day, by the number of days asked for. Everything else fails. */
const serve = (users: (days: number) => number) =>
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "https://example.invalid");
    if (!url.pathname.endsWith("/overview")) return Response.json({ message: "nope" }, { status: 500 });
    const days = Number(url.searchParams.get("days"));
    return Response.json(overview(days, users(days)));
  });

it("keeps the page when every extra request fails, without an error or a promise that all is well", async () => {
  serve(() => 37);
  render(<OverviewTab app={app} days={7} sub={[]} />);
  expect(within(await screen.findByRole("group", { name: "Active users" })).getByText("37")).toBeTruthy();
  await waitFor(() => expect(screen.getByText("Nothing stands out in what could be checked.")).toBeTruthy());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("nope")).toBeNull();
});

it("explains how to connect an app that never sent anything", async () => {
  serve(() => 0);
  render(<OverviewTab app={app} days={7} sub={[]} />);
  expect(await screen.findByRole("heading", { name: "Waiting for the first event" })).toBeTruthy();
  expect(screen.getByText(/pk_demo/)).toBeTruthy();
});

it("does not take a quiet week for a new app", async () => {
  serve((days) => (days === 365 ? 1 : 0));
  render(<OverviewTab app={app} days={7} sub={[]} />);
  expect(await screen.findByRole("heading", { name: "Vital signs" })).toBeTruthy();
  await screen.findByRole("group", { name: "Active users" });
  expect(screen.queryByRole("heading", { name: "Waiting for the first event" })).toBeNull();
});
