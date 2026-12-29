// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AlertRule, AlertsState, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { condition, toInput } from "../src/tabs/Alerts.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const principal = (role: "admin" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: null,
});
const admin = principal("admin", ["read", "write", "sourcemaps", "manage", "admin"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const crashRule: AlertRule = {
  id: "r1",
  name: "Crash-free 99%",
  kind: "crash_free",
  destinations: ["slack"],
  enabled: true,
  threshold: 99,
  windowHours: 24,
  minSessions: 100,
  state: "firing",
  lastValue: 97.5,
  lastEvaluatedAt: 1,
  lastFiredAt: 1,
  createdAt: 1,
  updatedAt: 1,
};

const state = (overrides: Partial<AlertsState> = {}): AlertsState => ({
  destinations: [
    { id: "slack", name: "Slack #alerts", type: "slack" },
    { id: "oncall", name: "On-call", type: "email" },
  ],
  rules: [crashRule],
  deliveries: [
    {
      id: "d1",
      ruleId: "r1",
      destination: "slack",
      kind: "crash_free",
      status: "failed",
      attempts: 6,
      nextAttemptAt: null,
      lastError: "HTTP 404",
      createdAt: Date.UTC(2026, 0, 2),
      sentAt: null,
      summary: "97.5% crash-free sessions",
    },
  ],
  ...overrides,
});

type Call = { method: string; path: string; body: any };
const serve = (routes: Record<string, (call: Call) => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? "GET",
      path: String(url).split("?")[0] as string,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};

const renderTab = (who: Principal) =>
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="alerts" sub={[]} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("shows rules, destinations and delivery history without edit controls for viewers", async () => {
  serve({ "GET /api/apps/app_1": () => Response.json(app), "GET /api/apps/app_1/alerts": () => Response.json(state()) });
  renderTab(viewer);
  expect(await screen.findByText("Crash-free 99%")).toBeTruthy();
  expect(screen.getByText("Below 99% over 24 h (at least 100 sessions)")).toBeTruthy();
  expect(screen.getByText("Below threshold")).toBeTruthy();
  expect(screen.getByText("Only people who can manage apps can change alert rules.")).toBeTruthy();
  expect(screen.getByText("HTTP 404", { exact: false })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New rule" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Send test/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
});

it("explains how to configure destinations when there are none", async () => {
  serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state({ destinations: [], rules: [], deliveries: [] })),
  });
  renderTab(admin);
  expect(await screen.findByText(/No destinations are configured yet/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New rule" })).toBeNull();
});

it("creates a rule, validating it first, and sends a test notification", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state()),
    "POST /api/apps/app_1/alerts": (call) => Response.json({ ...call.body, id: "r2", state: "ok" }, { status: 201 }),
    "POST /api/apps/app_1/alerts/test": () => Response.json({ queued: true }, { status: 202 }),
  });
  renderTab(admin);
  await click(await screen.findByRole("button", { name: "New rule" }));
  const form = screen.getByRole("form", { name: "New alert rule" });
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Checkout crashes" } });
  await click(within(form).getByRole("button", { name: "Create rule" }));
  expect(within(form).getByRole("alert").textContent).toBe("Choose at least one destination.");
  expect(calls.some((c) => c.method === "POST")).toBe(false);

  fireEvent.click(within(form).getByRole("checkbox", { name: /Crashes only/ }));
  fireEvent.click(within(form).getByRole("checkbox", { name: /On-call/ }));
  await click(within(form).getByRole("button", { name: "Create rule" }));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "Checkout crashes",
    kind: "new_issue",
    destinations: ["oncall"],
    enabled: true,
    fatalOnly: true,
  });
  expect(screen.getByRole("status").textContent).toBe("Alert rule created.");

  await click(screen.getByRole("button", { name: "Send test to Slack #alerts" }));
  expect(calls.find((c) => c.path.endsWith("/test"))?.body).toEqual({ destination: "slack" });
  expect(screen.getByRole("status").textContent).toBe("Test notification queued for Slack #alerts.");
});

it("confirms before deleting a rule", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state()),
    "DELETE /api/apps/app_1/alerts/r1": () => new Response(null, { status: 204 }),
  });
  renderTab(admin);
  await click(await screen.findByRole("button", { name: "Delete Crash-free 99%" }));
  const dialog = screen.getByRole("dialog");
  await click(within(dialog).getByRole("button", { name: "Delete rule" }));
  expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/apps/app_1/alerts/r1")).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Alert rule deleted.");
});

it("shows why a deletion failed in its dialog and not behind it", async () => {
  const digest = { id: "g1", name: "Team", destinations: ["slack"], enabled: true, frequency: "daily", hour: 9 } as const;
  const digests = [{ ...digest, timeZone: "UTC", nextRunAt: 1, createdAt: 1, updatedAt: 1 }];
  serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state({ digests })),
  });
  renderTab(admin);
  await screen.findByText("Crash-free 99%");
  for (const [open, confirm] of [
    ["Delete Crash-free 99%", "Delete rule"],
    ["Delete Team", "Delete digest"],
  ] as const) {
    await click(screen.getByRole("button", { name: open }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await click(within(dialog).getByRole("button", { name: confirm }));
    expect(screen.getAllByRole("alert")).toEqual([within(dialog).getByRole("alert")]);
    await click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  }
});

it("validates crash-free thresholds like the server", () => {
  const draft = {
    name: "CF",
    kind: "crash_free" as const,
    destinations: ["slack"],
    enabled: true,
    fatalOnly: false,
    threshold: "99.5",
    windowHours: "12",
    minSessions: "50",
    metric: "events" as const,
    eventName: "",
    condition: "drops" as const,
    limit: "50",
    minBaseline: "20",
  };
  expect(toInput(draft)).toEqual({
    input: {
      name: "CF",
      kind: "crash_free",
      destinations: ["slack"],
      enabled: true,
      threshold: 99.5,
      windowHours: 12,
      minSessions: 50,
    },
  });
  expect(toInput({ ...draft, threshold: "40" })).toEqual({ problem: "Use a threshold from 50 to 100%." });
  expect(toInput({ ...draft, windowHours: "1.5" })).toEqual({ problem: "Use a window of 1 to 168 hours." });
  expect(condition({ kind: "regression", name: "R", destinations: [], enabled: true, fatalOnly: false })).toBe(
    "Errors and crashes",
  );
});

it("creates a metric rule and shows only the fields its condition uses", async () => {
  const metricRule: AlertRule = {
    ...crashRule,
    id: "r3",
    name: "Checkouts",
    kind: "metric",
    metric: "events",
    eventName: "checkout",
    condition: "drops",
    threshold: 40,
    windowHours: 6,
    minBaseline: 30,
  };
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state({ rules: [metricRule] })),
    "POST /api/apps/app_1/alerts": (call) => Response.json({ ...call.body, id: "r4", state: "ok" }, { status: 201 }),
  });
  renderTab(admin);
  expect(
    await screen.findByText('Events "checkout" down 40% or more over 6 h against a week earlier (baseline at least 30)'),
  ).toBeTruthy();
  expect(screen.getByText("Triggered")).toBeTruthy();

  await click(screen.getByRole("button", { name: "New rule" }));
  const form = screen.getByRole("form", { name: "New alert rule" });
  const choose = (name: string, value: string) =>
    fireEvent.change(within(form).getByRole("combobox", { name }), { target: { value } });
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Low sales" } });
  fireEvent.change(within(form).getByRole("combobox", { name: /Notify on/ }), { target: { value: "metric" } });
  expect(within(form).getByRole("textbox", { name: "Event name (optional)" })).toBeTruthy();
  expect(within(form).getByRole("spinbutton", { name: "Minimum baseline" })).toBeTruthy();
  choose("Metric", "revenue");
  choose("Condition", "below");
  expect(within(form).queryByRole("textbox", { name: "Event name (optional)" })).toBeNull();
  expect(within(form).queryByRole("spinbutton", { name: "Minimum baseline" })).toBeNull();
  fireEvent.change(within(form).getByRole("spinbutton", { name: "Threshold" }), { target: { value: "100" } });
  fireEvent.click(within(form).getByRole("checkbox", { name: /On-call/ }));
  await click(within(form).getByRole("button", { name: "Create rule" }));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "Low sales",
    kind: "metric",
    destinations: ["oncall"],
    enabled: true,
    metric: "revenue",
    condition: "below",
    threshold: 100,
    windowHours: 24,
  });
});

it("validates metric rules like the server", () => {
  const draft = {
    name: "M",
    kind: "metric" as const,
    destinations: ["slack"],
    enabled: true,
    fatalOnly: false,
    threshold: "99",
    windowHours: "24",
    minSessions: "100",
    metric: "events" as const,
    eventName: " checkout ",
    condition: "drops" as const,
    limit: "50",
    minBaseline: "20",
  };
  const base = { name: "M", kind: "metric", destinations: ["slack"], enabled: true, windowHours: 24 } as const;
  expect(toInput(draft)).toEqual({
    input: { ...base, metric: "events", eventName: "checkout", condition: "drops", threshold: 50, minBaseline: 20 },
  });
  expect(toInput({ ...draft, limit: "101" })).toEqual({ problem: "Use a percentage above 0, up to 100." });
  expect(toInput({ ...draft, condition: "above", limit: "" })).toEqual({ problem: "Enter a threshold of 0 or more." });
  expect(toInput({ ...draft, windowHours: "200" })).toEqual({ problem: "Use a window of 1 to 168 hours." });
  expect(toInput({ ...draft, minBaseline: "0" })).toEqual({ problem: "Use a minimum baseline of 1 or more." });
  // The event name is dropped for other metrics.
  expect(toInput({ ...draft, metric: "sessions", condition: "rises", limit: "300" })).toEqual({
    input: { ...base, metric: "sessions", condition: "rises", threshold: 300, minBaseline: 20 },
  });
});

it("creates a rule about release recommendations", async () => {
  const saved: AlertRule = { ...crashRule, kind: "release", name: "Rollouts", minAction: "pause" };
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/alerts": () => Response.json(state({ rules: [saved] })),
    "POST /api/apps/app_1/alerts": (call) => Response.json({ ...call.body, id: "r4", state: "ok" }, { status: 201 }),
  });
  renderTab(admin);
  expect(await screen.findByText("When to pause or roll back")).toBeTruthy();
  expect(screen.getByText("Triggered")).toBeTruthy();
  await click(screen.getByRole("button", { name: "New rule" }));
  const form = within(screen.getByRole("form", { name: "New alert rule" }));
  fireEvent.change(form.getByRole("textbox", { name: "Name" }), { target: { value: "Bad updates" } });
  fireEvent.change(form.getByRole("combobox", { name: "Notify on" }), { target: { value: "release" } });
  fireEvent.change(form.getByRole("combobox", { name: "Recommendation" }), { target: { value: "consider_rollback" } });
  fireEvent.click(form.getByRole("checkbox", { name: /On-call/ }));
  await click(form.getByRole("button", { name: "Create rule" }));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "Bad updates",
    kind: "release",
    destinations: ["oncall"],
    enabled: true,
    minAction: "consider_rollback",
  });
});

it("creates a rule about services, whatever the app uses", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json({ ...app, modules: [] }),
    "GET /api/apps/app_1/alerts": () => Response.json(state()),
    "POST /api/apps/app_1/alerts": () => Response.json({}, { status: 201 }),
  });
  renderTab(admin);
  fireEvent.click(await screen.findByRole("button", { name: "New rule" }));
  fireEvent.change(screen.getByLabelText("Environment (optional)"), { target: { value: " production " } });
  fireEvent.click(screen.getByLabelText(/^Certificates/));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Backend" } });
  const [destination] = within(screen.getByRole("group", { name: "Send to" })).getAllByRole("checkbox") as HTMLInputElement[];
  if (!destination!.checked) fireEvent.click(destination!);
  fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({
    kind: "service",
    environment: "production",
    reminders: true,
    certificates: false,
  });
});

it("offers only what the app uses, and keeps what a rule already watches", async () => {
  const options = (name: string) =>
    within(screen.getByRole("combobox", { name }) as HTMLElement)
      .getAllByRole("option")
      .map((o) => o.textContent);
  const open = async (modules: string[], button: string, rules: AlertRule[] = []) => {
    cleanup();
    serve({
      "GET /api/apps/app_1": () => Response.json({ ...app, modules }),
      "GET /api/apps/app_1/alerts": () => Response.json(state({ rules })),
    });
    renderTab(admin);
    fireEvent.click(await screen.findByRole("button", { name: button }));
  };
  await open(["errors"], "New rule");
  expect(options("Notify on")).toEqual([
    "New issue",
    "Regression",
    "Crash-free sessions",
    "Number of errors",
    "Release recommendation",
    "Backend services",
  ]);
  fireEvent.change(screen.getByRole("combobox", { name: "Notify on" }), { target: { value: "metric" } });
  expect(options("Metric")).toEqual(["Errors"]);

  await open(["revenue"], "New rule");
  expect(options("Notify on")).toEqual(["Usage or revenue metric", "Backend services"]);
  expect(options("Metric")).toEqual(["Net revenue (USD)"]);

  await open(["revenue"], "Edit Crash-free 99%", [crashRule]);
  expect(options("Notify on")).toEqual(["Crash-free sessions", "Usage or revenue metric", "Backend services"]);
});
