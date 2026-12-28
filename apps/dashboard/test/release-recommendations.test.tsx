// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { AppInfo, MetricEvidence, Principal, RecommendationSettings, ReleaseRecommendation } from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { AccessProvider } from "../src/session.tsx";
import { ReleaseViews } from "../src/tabs/releases/ReleaseViews.tsx";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 1);
const metric = { enabled: true, margin: 0.1, action: "pause" as const, required: false };
const SETTINGS: RecommendationSettings = {
  evaluationDays: 14,
  minUsers: 200,
  minHours: 24,
  minCoverage: 0.9,
  maxSharedUsers: 0.5,
  followUpHours: 24,
  conversion: { event: "buy", where: [{ property: "plan", op: "eq", value: "pro" }] },
  metrics: {
    crashes: { enabled: true, margin: 0.005, action: "rollback", required: true },
    errors: metric,
    startup: metric,
    screens: metric,
    http: metric,
    conversion: metric,
    activation: metric,
    purchases: metric,
  },
};
const estimate = (value: number) => ({ value, low: value - 0.01, high: value + 0.01 });
const evidence = (next: Partial<MetricEvidence>): MetricEvidence => ({
  metric: "crashes",
  unit: "share",
  higherIs: "worse",
  margin: { value: 0.005, kind: "points" },
  required: true,
  action: "rollback",
  verdict: "harm",
  findings: [
    {
      item: null,
      percentile: null,
      users: { baseline: 4000, candidate: 1000 },
      baseline: estimate(0.02),
      candidate: estimate(0.06),
      difference: { value: 0.04, low: 0.02, high: 0.06 },
      verdict: "harm",
      reason: null,
    },
  ],
  ...next,
});
const side = (selector: object) => ({
  selector,
  window: { from: START, to: START + 40 * HOUR },
  firstSeen: START,
  lastSeen: START + 40 * HOUR,
  users: 1000,
  newUsers: 40,
  sessions: 2400,
  observedShare: 0.2,
  updates: 1,
  offered: null,
});
const advice = (next: Partial<ReleaseRecommendation> = {}): ReleaseRecommendation => ({
  action: "consider_rollback",
  reasons: [{ code: "signal", metric: "crashes", verdict: "harm" }],
  holds: [],
  doubts: ["from_a_newer_server"],
  platform: "ios",
  baseline: { updateId: "upd-a" },
  candidate: { updateId: "upd-b" },
  plan: { startedAt: START, check: 7, checks: 56, readUntil: START + 42 * HOUR, nextAt: START + 49 * HOUR, over: false },
  update: {
    id: "upd-b",
    channel: "production",
    runtimeVersion: "1.0.0",
    message: "New paywall",
    publishedAt: START,
    rollout: { status: "active", percentage: 25 },
  },
  evidence: [evidence({}), evidence({ metric: "startup", unit: "ms", verdict: "insufficient", findings: [] })],
  sides: { baseline: side({ updateId: "upd-a" }), candidate: side({ updateId: "upd-b" }) },
  coverage: { total: 9000, unknown: 10, sharedUsers: 130 },
  rollback: {
    updateId: "upd-a",
    verified: true,
    checks: [
      { check: "earlier_update", ok: true },
      { check: "files", ok: true },
    ],
  },
  incidents: [],
  ...next,
});
const option = (value: string, first: number) => ({ value, users: 500, firstSeen: START + first, lastSeen: START + 40 * HOUR });
const OPTIONS = {
  platforms: [
    {
      platform: "ios",
      appVersion: [option("2.1.0", 24 * HOUR), option("2.0.0", 0)],
      buildNumber: [],
      updateId: [],
      releaseId: [],
      deploymentId: [],
      environment: [],
      channel: [],
      runtimeVersion: [],
    },
  ],
};

let recommendations: ReleaseRecommendation[];
let incidents: object[];
let sent: { method: string; path: string; body: any }[];
beforeEach(() => {
  recommendations = [advice()];
  incidents = [];
  sent = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const { pathname } = new URL(path, "http://localhost");
    const method = init.method ?? "GET";
    if (method !== "GET")
      sent.push({ method, path: pathname, body: init.body === undefined ? null : JSON.parse(String(init.body)) });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (pathname.endsWith("/release-recommendations"))
      return Response.json(
        method === "POST"
          ? advice({ update: null, candidate: { appVersion: "2.1.0" }, action: "observe" })
          : { settings: SETTINGS, recommendations },
      );
    if (pathname.endsWith("/settings")) return Response.json(SETTINGS);
    if (pathname.endsWith("/external-incidents")) return Response.json(method === "GET" ? { incidents } : {});
    if (pathname.endsWith("/options")) return Response.json(OPTIONS);
    if (pathname.endsWith("/events")) return Response.json({ track: [{ name: "buy" }, { name: "signup" }], screen: [] });
    return Response.json({ error: "not found" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  forgetReports();
  vi.unstubAllGlobals();
});

const show = (permissions: Principal["permissions"]) => {
  const app = { id: "app_1", name: "Demo", publicKey: "pk_demo", createdAt: 0 } as AppInfo;
  const principal: Principal = {
    kind: "member",
    id: "self",
    name: "Self",
    email: "self@example.invalid",
    role: "viewer",
    permissions,
    appIds: null,
  };
  return render(
    <AccessProvider principal={principal}>
      <ReleaseViews app={app} days={30} sub={["recommendations"]} reloadApp={() => {}} />
    </AccessProvider>,
  );
};

it("says what to do, why, and what was verified to go back to", async () => {
  show(["read"]);
  const region = within(await screen.findByRole("region", { name: "Recommendation for New paywall" }));
  expect(region.getAllByText("Consider a rollback").length).toBeGreaterThan(0);
  expect(region.getByText("People with a crash: worse beyond the margin.")).toBeTruthy();
  expect(region.getByText("7 of 56")).toBeTruthy();
  expect(region.getByText("25.0%, in progress")).toBeTruthy();
  expect(region.getByText("+2.0 pp to +6.0 pp")).toBeTruthy();
  // A metric without data is never shown as fine.
  expect(region.getByText("no data on either side")).toBeTruthy();
  expect(region.getByText("Going back: verified")).toBeTruthy();
  expect(region.getByRole("link", { name: /Prepare the command/ }).getAttribute("href")).toBe("#/apps/app_1/ota");
  // Only people who can manage the app see the thresholds, and only those who can write add incidents.
  expect(screen.queryByRole("button", { name: "Change thresholds" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add incident" })).toBeNull();
  expect(await screen.findByText(/this does not mean that nothing happened/)).toBeTruthy();
});

it("explains what holds back a stronger action", async () => {
  recommendations = [
    advice({
      action: "pause",
      holds: ["external_incident", "no_rollback"],
      doubts: ["external_incident", "low_coverage"],
      update: { ...advice().update!, rollout: { status: "paused", percentage: 25 } },
      rollback: { updateId: "upd-a", verified: false, checks: [{ check: "files", ok: false }] },
      incidents: [{ id: "i1", title: "Payment outage", startedAt: START, endedAt: null }],
    }),
  ];
  show(["read"]);
  expect(await screen.findByText("Keep it paused")).toBeTruthy();
  expect(screen.getByText("No earlier update could be verified to go back to.")).toBeTruthy();
  // Each doubt is said once.
  expect(screen.getAllByText("An incident outside the app may explain part of the difference.")).toHaveLength(1);
  expect(screen.getByText(/Less than 90.0% of the records/)).toBeTruthy();
  expect(screen.getByText(/^Payment outage/)).toBeTruthy();
  expect(screen.getByText("Going back: not verified")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Prepare the command/ })).toBeNull();
});

it("changes the thresholds and keeps the rest as it was", async () => {
  show(["read", "write", "manage"]);
  fireEvent.click(await screen.findByRole("button", { name: "Change thresholds" }));
  const margin = screen.getByLabelText<HTMLInputElement>("Margin: People with a crash");
  expect(margin.value).toBe("0.5");
  fireEvent.change(margin, { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("People on each side, at least"), { target: { value: "500" } });
  fireEvent.click(screen.getByLabelText("Screen loads"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    method: "PUT",
    path: "/api/apps/app_1/release-recommendations/settings",
    body: {
      ...SETTINGS,
      minUsers: 500,
      metrics: {
        ...SETTINGS.metrics,
        crashes: { ...SETTINGS.metrics.crashes, margin: 0.01 },
        screens: { ...metric, enabled: false },
      },
    },
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
});

it("writes down an incident and deletes another", async () => {
  incidents = [{ id: "i1", title: "Outage", startedAt: START, endedAt: START + HOUR, platform: "ios" }];
  show(["read", "write"]);
  fireEvent.click(await screen.findByRole("button", { name: "Add incident" }));
  fireEvent.change(screen.getByLabelText("What happened"), { target: { value: " Attack " } });
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "2026-11-02T10:00" } });
  fireEvent.change(screen.getByLabelText("End, if it is over"), { target: { value: "2026-11-02T09:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Save incident" }));
  expect((await screen.findByRole("alert")).textContent).toContain("must not be before");
  fireEvent.change(screen.getByLabelText("End, if it is over"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save incident" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    method: "POST",
    body: { title: "Attack", startedAt: new Date("2026-11-02T10:00").getTime(), endedAt: null, platform: null },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Delete Outage" }));
  await waitFor(() => expect(sent[1]).toMatchObject({ method: "DELETE", path: "/api/apps/app_1/external-incidents/i1" }));
});

it("evaluates two versions of a store from the day the new one was first seen", async () => {
  recommendations = [];
  show(["read"]);
  expect(await screen.findByText("No updates under evaluation")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Evaluate" }));
  await screen.findByRole("region", { name: "Recommendation for 2.1.0" });
  expect(sent).toEqual([
    {
      method: "POST",
      path: "/api/apps/app_1/release-recommendations",
      body: {
        platform: "ios",
        baseline: { appVersion: "2.0.0" },
        candidate: { appVersion: "2.1.0" },
        since: "2026-11-02",
        segment: {},
      },
    },
  ]);
});
