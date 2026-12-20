// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal, Report, ReportDefinition, ReportWidget, WidgetResult } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { blankReport, change, move, reportProblem, toWidget, widgetTitle } from "../src/tabs/Reports.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
});

const principal = (role: "editor" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: null,
});
const editor = principal("editor", ["read", "write", "sourcemaps"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const definition: ReportDefinition = {
  range: { type: "relative", days: 7 },
  filters: { platforms: [], appVersions: [] },
  widgets: [
    { id: "users", type: "kpi", metric: "active_users" },
    { id: "top", type: "top_events", kind: "track", limit: 5 },
  ],
};

const saved = (overrides: Partial<Report> = {}): Report => ({
  id: "rep1",
  name: "Weekly health",
  description: "What we look at on Mondays",
  visibility: "shared",
  definition,
  owner: { id: "self", name: "self@example.invalid" },
  mine: true,
  canEdit: true,
  canDelete: true,
  revision: 3,
  createdAt: Date.UTC(2026, 0, 1),
  updatedAt: Date.UTC(2026, 0, 2),
  ...overrides,
});

/** Fake results for whatever widgets the preview asks for. */
const results = (def: ReportDefinition): WidgetResult[] =>
  def.widgets.map((w): WidgetResult => {
    switch (w.type) {
      case "kpi":
        return { id: w.id, type: "kpi", value: 120, previous: 100 };
      case "trend":
        return { id: w.id, type: "trend", points: [{ day: "2026-01-01", value: 3 }] };
      case "top_events":
        return { id: w.id, type: "top_events", rows: [{ name: "purchase", count: 42, users: 7 }] };
      case "breakdown":
        return { id: w.id, type: "breakdown", rows: [{ value: "ios", metric: 9 }] };
      case "top_issues":
        return { id: w.id, type: "top_issues", rows: [] };
    }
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

const common = {
  "GET /api/apps/app_1": () => Response.json(app),
  "GET /api/apps/app_1/reports/options": () =>
    Response.json({ platforms: ["ios", "android"], appVersions: ["2.0.0"], events: ["purchase"] }),
  "POST /api/apps/app_1/reports/preview": (call: Call) =>
    Response.json({ range: { from: 0, to: 1, days: 7 }, widgets: results(call.body), truncated: false }),
};

const renderTab = (who: Principal, sub: string[] = []) =>
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="reports" sub={sub} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("lists saved reports and only offers to create them to people who can write", async () => {
  serve({ ...common, "GET /api/apps/app_1/reports": () => Response.json({ reports: [saved()] }) });
  renderTab(viewer);
  expect(await screen.findByRole("link", { name: "Weekly health" })).toBeTruthy();
  expect(screen.getByText("Last 7 days")).toBeTruthy();
  expect(screen.getByText("Shared")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New report" })).toBeNull();
  cleanup();

  serve({ ...common, "GET /api/apps/app_1/reports": () => Response.json({ reports: [] }) });
  renderTab(editor);
  await click(await screen.findByRole("button", { name: "New report" }));
  expect(window.location.hash).toBe("#/apps/app_1/reports/new");
});

it("reopens a report, reorders and adds widgets, and saves the edited revision", async () => {
  let current = saved();
  const calls = serve({
    ...common,
    "GET /api/apps/app_1/reports/rep1": () => Response.json(current),
    "PUT /api/apps/app_1/reports/rep1": (call) => {
      current = saved({ ...call.body, revision: 4 });
      return Response.json(current);
    },
  });
  renderTab(editor, ["rep1"]);
  // Widgets render with the computed results.
  expect(await screen.findByText("120")).toBeTruthy();
  expect(screen.getByText("+20.0% vs previous period")).toBeTruthy();
  expect(await screen.findByText("purchase")).toBeTruthy();

  await click(screen.getByRole("button", { name: "Edit report" }));
  await click(screen.getByRole("button", { name: "Move Top events up" }));
  await click(screen.getByRole("button", { name: "Add widget" }));
  const form = screen.getByRole("form", { name: "Add a widget" });
  fireEvent.change(within(form).getByRole("combobox", { name: "Widget" }), { target: { value: "breakdown" } });
  fireEvent.change(within(form).getByRole("combobox", { name: "By" }), { target: { value: "app_version" } });
  await click(within(form).getByRole("button", { name: "Add widget" }));
  expect(screen.getByRole("region", { name: "Sessions by app version" })).toBeTruthy();
  await click(screen.getByRole("button", { name: "Remove Active users" }));
  expect(screen.getByText("Unsaved changes")).toBeTruthy();

  await click(screen.getByRole("button", { name: "Save report" }));
  const put = calls.find((c) => c.method === "PUT");
  expect(put?.body.revision).toBe(3);
  expect(put?.body.definition.widgets.map((w: ReportWidget) => w.type)).toEqual(["top_events", "breakdown"]);
  expect(put?.body.definition.widgets[1]).toMatchObject({ dimension: "app_version", metric: "sessions", limit: 10 });
  expect(await screen.findByText("Report saved.")).toBeTruthy();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

it("explains a save conflict and reloads the newer revision", async () => {
  let revision = 3;
  serve({
    ...common,
    "GET /api/apps/app_1/reports/rep1": () =>
      Response.json(saved({ revision, name: revision > 3 ? "Renamed" : "Weekly health" })),
    "PUT /api/apps/app_1/reports/rep1": () =>
      Response.json({ error: "This report changed since you opened it" }, { status: 409 }),
  });
  renderTab(editor, ["rep1"]);
  await click(await screen.findByRole("button", { name: "Edit report" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Mine" } });
  await click(screen.getByRole("button", { name: "Save report" }));
  expect(screen.getByRole("alert").textContent).toContain("Someone saved this report after you opened it");
  revision = 4;
  await click(screen.getByRole("button", { name: "Reload report" }));
  expect(await screen.findByRole("heading", { name: "Renamed" })).toBeTruthy();
});

it("lets readers explore a shared report without saving it", async () => {
  serve({
    ...common,
    "GET /api/apps/app_1/reports/rep1": () => Response.json(saved({ mine: false, canEdit: false, canDelete: false })),
  });
  renderTab(viewer, ["rep1"]);
  expect(await screen.findByText("120")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit report" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save report" })).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Date range" }), { target: { value: "30" } });
  expect(screen.getByText(/you cannot save this report/)).toBeTruthy();
});

it("creates a report and opens it", async () => {
  const calls = serve({
    ...common,
    "POST /api/apps/app_1/reports": (call) => Response.json(saved({ ...call.body, id: "rep9", revision: 1 }), { status: 201 }),
  });
  renderTab(editor, ["new"]);
  await click(await screen.findByRole("button", { name: "Create report" }));
  expect(screen.getByRole("alert").textContent).toBe("Enter a name of up to 80 characters.");
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Launch" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Who can see it" }), { target: { value: "shared" } });
  fireEvent.click(screen.getByText("Filters"));
  fireEvent.click(screen.getByRole("checkbox", { name: "android" }));
  await click(screen.getByRole("button", { name: "Create report" }));
  const post = calls.find((c) => c.method === "POST" && c.path === "/api/apps/app_1/reports");
  expect(post?.body).toMatchObject({
    name: "Launch",
    visibility: "shared",
    definition: { range: { type: "relative", days: 30 }, filters: { platforms: ["android"], appVersions: [] } },
  });
  await waitFor(() => expect(window.location.hash).toBe("#/apps/app_1/reports/rep9"));
});

it("validates widgets and reports like the server", () => {
  const draft = {
    type: "top_events" as const,
    title: "",
    metric: "events" as const,
    event: "",
    kind: "screen" as const,
    dimension: "platform" as const,
    breakdownMetric: "sessions" as const,
    limit: "25",
    fatalOnly: false,
  };
  expect(toWidget(draft, "w1")).toEqual({ problem: "Show from 1 to 20 rows." });
  expect(toWidget({ ...draft, limit: "5" }, "w1")).toEqual({
    widget: { id: "w1", type: "top_events", kind: "screen", limit: 5 },
  });
  expect(toWidget({ ...draft, type: "kpi", event: " purchase " }, "w2")).toEqual({
    widget: { id: "w2", type: "kpi", metric: "events", event: "purchase" },
  });
  expect(widgetTitle({ id: "a", type: "trend", metric: "events", event: "purchase" })).toBe("purchase per day");
  expect(widgetTitle({ id: "a", type: "top_issues", fatalOnly: true, limit: 5, title: "Mine" })).toBe("Mine");
  expect(move(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
  expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  expect(change("crash_free_sessions", 0.98, 0.995)).toBe("−1.5 pts vs previous period");
  expect(change("sessions", 5, 0)).toBe("New this period");
  expect(reportProblem({ ...blankReport(), name: "R" })).toBeNull();
  expect(
    reportProblem({
      ...blankReport(),
      name: "R",
      definition: { ...blankReport().definition, range: { type: "absolute", from: "2025-01-01", to: "2026-06-01" } },
    }),
  ).toBe("Use a range of at most 366 days.");
});
