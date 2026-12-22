// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal, Report, ReportDefinition, ReportWidget, WidgetResult } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { groupWidgets, reportProblem, startingPoints } from "../src/tabs/Reports.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

const editor: Principal = {
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "editor",
  permissions: ["read", "write"],
  appIds: null,
};
const kpi = (id: string): ReportWidget => ({ id, type: "kpi", metric: "sessions" });
const trend = (id: string, title?: string): ReportWidget => ({ id, type: "trend", metric: "sessions", ...(title && { title }) });
const top = (id: string): ReportWidget => ({ id, type: "top_events", kind: "track", limit: 5 });

const saved = (widgets: ReportWidget[]): Report => ({
  id: "rep1",
  name: "Weekly health",
  description: "",
  visibility: "shared",
  definition: { range: { type: "relative", days: 7 }, filters: { platforms: ["ios"], appVersions: [] }, widgets },
  owner: { id: "self", name: "self@example.invalid" },
  mine: true,
  canEdit: true,
  canDelete: true,
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
});

const results = (definition: ReportDefinition): WidgetResult[] =>
  definition.widgets.map((w): WidgetResult => {
    if (w.type === "kpi") return { id: w.id, type: "kpi", value: 150, previous: 100 };
    if (w.type === "trend")
      return {
        id: w.id,
        type: "trend",
        points: [
          { day: "2026-01-01", value: 3 },
          { day: "2026-01-02", value: 4 },
        ],
      };
    return { id: w.id, type: "top_events", rows: [{ name: "purchase", count: 42, users: 1 }] };
  });

const open = async (widgets: ReportWidget[] | null, sub: string[]) => {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("?")[0] as string;
    if (path.endsWith("/reports/preview"))
      return Response.json({
        range: { from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 0, 7), days: 7 },
        widgets: results(JSON.parse(init.body as string)),
        truncated: false,
      });
    if (path.endsWith("/reports/options")) return Response.json({ platforms: ["ios"], appVersions: [], events: [] });
    if (path.endsWith("/reports/rep1")) return Response.json(saved(widgets ?? []));
    if (path.endsWith("/reports")) return Response.json({ reports: [] });
    if (path.endsWith("/apps/app_1")) return Response.json({ id: "app_1", name: "Demo", publicKey: "pk_demo", createdAt: 0 });
    return Response.json({ error: "not found" }, { status: 404 });
  });
  const view = (path: string[]) => (
    <AccessProvider principal={editor}>
      <AppView appId="app_1" tab="reports" sub={path} />
    </AccessProvider>
  );
  const { rerender } = render(view(sub));
  return (path: string[]) => rerender(view(path));
};

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });

it("groups neighbors of one kind without changing the saved order", () => {
  const shape = (widgets: ReportWidget[]) => groupWidgets(widgets).map((b) => [b.kind, b.widgets.map((w) => w.id).join("")]);
  expect(shape([kpi("a"), kpi("b"), trend("c"), top("d"), top("e"), kpi("f")])).toEqual([
    ["kpis", "ab"],
    ["trends", "c"],
    ["lists", "de"],
    ["kpis", "f"],
  ]);
  expect(shape(["a", "b", "c", "d", "e"].map(kpi))).toEqual([
    ["kpis", "abcd"],
    ["kpis", "e"],
  ]);
  // A recorder tells its channels by name, so two equal titles cannot share one.
  expect(shape([trend("a"), trend("b", "Mine"), trend("c")])).toEqual([
    ["trends", "ab"],
    ["trends", "c"],
  ]);
  expect(groupWidgets([])).toEqual([]);
});

it("draws neighboring trends in one recorder, with the figure of the whole period", async () => {
  await open([trend("a", "All sessions"), trend("b", "Mine"), top("c")], ["rep1"]);
  const channel = await screen.findByRole("group", { name: "All sessions" });
  expect(screen.getByRole("group", { name: "Mine" })).toBeTruthy();
  expect(screen.getAllByRole("img", { name: /^Per day: All sessions, Mine/ })).toHaveLength(1);
  expect(await within(channel).findByText("150")).toBeTruthy();
  expect(within(channel).getByText("up 50% on the 7 days before")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Top events" })).toBeTruthy();
  expect(screen.getByText("Jan 1 to Jan 7")).toBeTruthy();
  expect(screen.getByText("iOS")).toBeTruthy();
});

it("keeps the keyboard on a widget that moves, and says where it went", async () => {
  await open([kpi("a"), top("b"), top("c")], ["rep1"]);
  await click(await screen.findByRole("button", { name: "Edit report" }));
  const down = screen.getByRole("button", { name: "Move Sessions down" });
  down.focus();
  await click(down);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move Sessions down" }));
  expect(screen.getByRole("status").textContent).toBe("Sessions is now 2 of 3.");
  await click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Weekly health" }));
});

it("offers starting points that open an unsaved draft", async () => {
  for (const point of startingPoints) expect(reportProblem(point.create())).toBeNull();
  const navigate = await open(null, []);
  await click(await screen.findByRole("button", { name: "Use this: Growth" }));
  expect(window.location.hash).toBe("#/apps/app_1/reports/new");
  navigate(["new"]);
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Growth");
  expect(screen.getByRole("region", { name: "Sessions by platform" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create report" })).toBeTruthy();
});
