// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Module, Portfolio as PortfolioData, Principal } from "../src/api.ts";
import type { PortfolioIncident } from "../src/attention.ts";
import "../src/AppView.tsx";
import { Portfolio, roundUp } from "../src/Portfolio.tsx";
import { forgetReports } from "../src/report-cache.ts";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  forgetReports();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const DAY = 86_400_000;
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** `perDay` users and net revenue, after a refund of 2, for the last `recent` days, half of them before. */
const daily = (days: number, perDay: number) =>
  Array.from({ length: days }, (_, i) => {
    const half = days - i > 31 ? 0.5 : 1;
    const net = perDay * half;
    return { day: isoDay(Date.now() - (days - 1 - i) * DAY), users: net, revenue: net + 2, refunds: -2 };
  });

const portfolio = (days: number, count = 2, modules: Module[][] = []): PortfolioData => {
  const apps = Array.from({ length: count }, (_, i) => ({
    id: `app-${i}`,
    name: `App ${i}`,
    modules: modules[i],
    publicKey: "pk_demo",
    environment: "production",
    revenueCat: {},
    activeUsers: 100 * (i + 1),
    mau: 100,
    netRevenue: 1000 * (i + 1),
    mrr: 50,
    activeSubscriptions: 5,
    arpu: 1,
    crashFreeSessions: 0.97,
    openIssues: 1,
    newFeedback: 0,
    daily: daily(days, 10 * (i + 1)),
  }));
  return {
    apps,
    totals: { netRevenue: 3000, mrr: 100, activeUsers: 300, activeSubscriptions: 10 },
  } as unknown as PortfolioData;
};

const incident = (id: string, extra: Partial<PortfolioIncident> = {}): PortfolioIncident =>
  ({
    id,
    appId: "app-0",
    appName: "App 0",
    type: `Error${id}`,
    status: "open",
    users: 3,
    fatal: 0,
    events: 4,
    lastSeen: Date.now() - 60_000,
    ...extra,
  }) as PortfolioIncident;

const health = {
  days: 30,
  platforms: [
    {
      platform: "ios",
      releases: [
        {
          version: "2.0.0",
          crashFreeSessions: 0.96,
          comparison: { verdict: "stable", baseline: null },
          ota: null,
          sessions: 200,
          crashedSessions: 8,
          users: 100,
          adoption: 1,
          firstSeen: 1,
          lastSeen: 2,
        },
      ],
    },
  ],
};

const serve = ({
  count = 2,
  modules,
  fail = () => false,
}: { count?: number; modules?: Module[][]; fail?: (url: string) => boolean } = {}) => {
  const asked: string[] = [];
  let busy = 0;
  const most = { value: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://example.invalid");
      asked.push(url.pathname + url.search);
      const perApp = /^\/api\/apps\/app-/.test(url.pathname);
      if (perApp) most.value = Math.max(most.value, ++busy);
      await new Promise((done) => setTimeout(done, 1));
      if (perApp) busy--;
      if (fail(input)) return Response.json({ message: "Not available" }, { status: 500 });
      if (url.pathname === "/api/portfolio")
        return Response.json(portfolio(Number(url.searchParams.get("days")), count, modules));
      if (url.pathname === "/api/portfolio/incidents") {
        const filter = url.searchParams.get("filter");
        const page = Number(url.searchParams.get("page"));
        if (filter === "fatal") return Response.json({ rows: [], more: false });
        return Response.json(
          page === 0
            ? {
                rows: [incident("A", { status: "regressed" }), incident("B", { lastSeen: Date.now() - 9 * DAY, fatal: 2 })],
                more: true,
              }
            : { rows: [incident("C")], more: false },
        );
      }
      if (url.pathname.endsWith("/release-health")) return Response.json(health);
      if (url.pathname.endsWith("/reports/preview")) {
        expect(JSON.parse(String(init?.body)).widgets[0].metric).toBe("active_users");
        return Response.json({ widgets: [{ id: "active_users", type: "kpi", value: 120, previous: 100 }] });
      }
      return Response.json({}, { status: 404 });
    }),
  );
  return { asked, most };
};

const show = () =>
  render(
    <AccessProvider principal={{ permissions: ["read"], role: "viewer", appIds: null } as unknown as Principal}>
      <Portfolio />
    </AccessProvider>,
  );
/** The section once the page has its data: the skeleton has the same headings. */
const section = async (name: string) => {
  await screen.findByRole("heading", { name: "Incidents" });
  return screen.getByRole("heading", { name, level: 2 }).closest("section") as HTMLElement;
};

it("rounds the shared scale up to a number people can read", () => {
  expect([0, 7, 100, 101, 163, 283.5, 9_400].map(roundUp)).toEqual([1, 8, 100, 150, 200, 300, 10_000]);
});

it("compares every app with the days before and reads crash-free sessions on its latest release", async () => {
  const { asked } = serve();
  show();
  const apps = within(await section("By app"));
  await waitFor(() => expect(apps.getAllByText("on 2.0.0, 97.0% in all")).toHaveLength(2));
  expect(apps.getAllByText("96.0%")).toHaveLength(2);
  expect(apps.getAllByRole("link").map((a) => a.textContent)).toEqual(["App 1", "App 0"]);
  // Users from the report preview, and net revenue from the longer portfolio.
  const row = apps.getByRole("link", { name: "App 0" }).closest("li");
  expect(row?.textContent).toMatch(/Active users100.{0,3}20%/);
  expect(row?.textContent).toMatch(/Net revenue\$1,000\.00.{0,3}100%/);
  // A 401 there would sign the person out.
  expect(asked).not.toContain("/api/apps");
  expect(asked).toContain("/api/portfolio?days=61");
});

it("shows of each app only what it uses", async () => {
  const { asked } = serve({ modules: [["errors"], ["analytics", "errors"]] });
  show();
  const apps = within(await section("By app"));
  const row = (name: string) => apps.getByRole("link", { name }).closest("li")?.textContent;
  await waitFor(() => expect(row("App 1")).toMatch(/Active users200/));
  expect(row("App 0")).toMatch(/1 open issue/);
  expect(row("App 0")).not.toMatch(/Active users|Net revenue|feedback/);
  const previews = () => asked.filter((p) => p.includes("/reports/preview"));
  await waitFor(() => expect(previews()).toEqual(["/api/apps/app-1/reports/preview"]));
  // No app uses revenue, so the page does not mention it.
  expect(document.body.textContent).not.toMatch(/revenue|MRR|subscriptions/i);
  expect(screen.getByText(/up to 20 users a day/)).toBeTruthy();
});

it("leaves incidents and totals out when no app has them", async () => {
  const { asked } = serve({ count: 1, modules: [["flags"]] });
  show();
  await waitFor(() => expect(screen.getAllByRole("link", { name: "App 0" }).length).toBeGreaterThan(0));
  await screen.findByRole("list");
  expect(screen.queryByRole("heading", { name: "Incidents" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "All apps" })).toBeNull();
  expect(asked.filter((p) => p.includes("incidents") || p.startsWith("/api/apps/"))).toEqual([]);
});

it("reads any day of a trace with the arrow keys", async () => {
  serve({ count: 1 });
  show();
  const trace = await screen.findByRole("img", { name: /^Net revenue per day in App 0/ });
  fireEvent.keyDown(trace, { key: "End" });
  const metric = trace.parentElement as HTMLElement;
  expect(within(metric).getByText("$10.00")).toBeTruthy();
  fireEvent.blur(trace);
  expect(within(metric).getByText("$1,000.00")).toBeTruthy();
});

it("shows eight apps first and never asks for more than four at a time", async () => {
  const { asked, most } = serve({ count: 11 });
  show();
  const apps = within(await section("By app"));
  await waitFor(() => expect(asked.filter((p) => p.includes("/reports/preview"))).toHaveLength(8));
  expect(apps.getAllByRole("listitem")).toHaveLength(8);
  fireEvent.click(apps.getByRole("button", { name: "Show all 11" }));
  expect(apps.getAllByRole("listitem")).toHaveLength(11);
  await waitFor(() => expect(asked.filter((p) => p.includes("/release-health"))).toHaveLength(11));
  await waitFor(() => expect(asked.filter((p) => p.includes("/reports/preview"))).toHaveLength(11));
  expect(most.value).toBeLessThanOrEqual(4);
});

it("keeps the page when what it adds fails", async () => {
  serve({ fail: (url) => url.includes("/api/apps/") || url.includes("days=61") });
  show();
  const apps = within(await section("By app"));
  await waitFor(() => expect(screen.getByText("ErrorA").closest("table")).toBeTruthy());
  expect(apps.getAllByText("97.0%")).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("pages and filters the incidents, and asks for the first page only once", async () => {
  const { asked } = serve();
  show();
  const incidents = within(await section("Incidents"));
  const first = await incidents.findByRole("link", { name: "ErrorA" });
  expect(first.getAttribute("href")).toBe("#/apps/app-0/errors/A");
  expect(incidents.getByText("Regressed")).toBeTruthy();
  expect(incidents.getByText("Open, quiet")).toBeTruthy();
  expect(asked.filter((p) => p.includes("/incidents"))).toHaveLength(1);

  fireEvent.click(incidents.getByRole("button", { name: "Next" }));
  await incidents.findByRole("link", { name: "ErrorC" });
  expect((incidents.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(incidents.getByLabelText("Filter incidents"), { target: { value: "fatal" } });
  fireEvent.click(await incidents.findByRole("button", { name: "Clear filters" }));
  await incidents.findByRole("link", { name: "ErrorA" });
  expect(asked.filter((p) => p.includes("filter=all&page=0"))).toHaveLength(1);
});

it("says so when the incidents cannot be loaded, with a way to retry", async () => {
  let broken = true;
  serve({ fail: (url) => broken && url.includes("/incidents") });
  show();
  const incidents = within(await section("Incidents"));
  const alert = await incidents.findByRole("alert");
  broken = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await incidents.findByRole("link", { name: "ErrorA" });
});
