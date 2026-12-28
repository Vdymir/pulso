// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { AppInfo, Module, Overview } from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { OverviewTab } from "../src/tabs/Overview.tsx";

afterEach(() => {
  cleanup();
  forgetReports();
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

describe("follows the modules of the app", () => {
  /** Answers every route and lists what was asked, without the queries. */
  const serveAll = (over: Partial<Overview["kpis"]> = {}, lastData = {}) => {
    const asked = new Set<string>();
    vi.stubGlobal("fetch", async (input: string) => {
      const { pathname, searchParams } = new URL(input, "https://example.invalid");
      const route = pathname.replace("/api/apps/demo/", "");
      asked.add(route);
      if (route === "overview") {
        const data = overview(Number(searchParams.get("days")), 0);
        const errors = over.errors ?? 0;
        return Response.json({
          ...data,
          kpis: { ...data.kpis, ...over },
          daily: data.daily.map((d) => ({ ...d, errors })),
        });
      }
      if (route === "modules") return Response.json({ modules: [], lastData });
      if (route === "alerts") return Response.json({ rules: [], destinations: [], deliveries: [] });
      if (route === "release-health") return Response.json({ platforms: [] });
      if (route === "issues")
        return Response.json([
          { id: "i1", type: "TypeError", message: "x", status: "open", fatal: 0, users: 2, events: 5, last_seen: Date.now() },
        ]);
      return Response.json({ message: "nope" }, { status: 500 });
    });
    return asked;
  };
  const show = (...modules: Module[]) => render(<OverviewTab app={{ ...app, modules }} days={7} sub={[]} />);
  const titles = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);

  it("shows only errors, and asks for nothing else", async () => {
    const asked = serveAll({ errors: 5, openIssues: 1 });
    show("errors");
    expect(await screen.findByText("TypeError affects 2 users")).toBeTruthy();
    await waitFor(() => expect(asked).toContain("alerts"));
    expect(titles()).toEqual(["Needs attention", "Vital signs", "Most common issues"]);
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).not.toContain("Active users");
    expect(screen.getByRole("group", { name: "Errors" })).toBeTruthy();
    // No sessions, so no rate: 100% would be a promise nobody measured.
    expect(screen.queryByRole("group", { name: "Crash-free sessions" })).toBeNull();
    expect(screen.queryByText("Connect RevenueCat")).toBeNull();
    for (const route of ["revenue", "payer-alerts"]) expect(asked).not.toContain(route);
  });

  it("shows the crash-free rate of an app that sends sessions with its errors", async () => {
    serveAll({ errors: 5, sessions: 40, crashFreeSessions: 0.9 });
    show("errors");
    expect(await screen.findByRole("group", { name: "Crash-free sessions" })).toBeTruthy();
    expect(titles()).toContain("Releases");
  });

  it("does not wait for a first event that only shows elsewhere", async () => {
    serveAll({}, { performance: 1 });
    show("performance");
    expect(await screen.findByRole("heading", { name: "What this app uses" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe("#/apps/demo/performance");
    cleanup();
    forgetReports();
    // Flags are read and never send anything.
    serveAll();
    show("flags");
    expect(await screen.findByRole("heading", { name: "What this app uses" })).toBeTruthy();
  });

  it("explains how to connect only the parts that the app uses", async () => {
    serveAll();
    show("errors");
    expect(await screen.findByText(/pulso-cli init --only errors --endpoint \S+ --key pk_/)).toBeTruthy();
    // No error may ever come, so it says how to prove that it works.
    expect(screen.getByRole("heading", { name: "Send a test error" })).toBeTruthy();
    expect(screen.queryByText("Connect RevenueCat")).toBeNull();
    cleanup();
    forgetReports();
    show("revenue");
    expect(await screen.findByRole("heading", { name: "Connect RevenueCat" })).toBeTruthy();
    expect(screen.queryByText(/pk_demo/)).toBeNull();
  });
});
