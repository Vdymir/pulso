// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppInfo, Performance } from "../src/api.ts";
import "../src/AppView.tsx";
import { PerformanceTab, readings } from "../src/tabs/Performance.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} } as AppInfo;
const stat = { count: 10, p50: 100, p75: 200, p95: 400 };
const route = (path: string, count: number, errorRate: number | null) => ({
  method: "GET",
  host: "example.invalid",
  path,
  count,
  p50: 1,
  p95: 2,
  errorRate,
});
const perf: Performance = {
  metrics: [
    { name: "app.start", unit: "ms", ...stat, p75: 900 },
    { name: "web.lcp", unit: "ms", ...stat },
  ],
  http: [route("/a", 300, 0.01), route("/b", 100, 0.05), route("/c", 0, null)],
  trends: {
    "app.start": [
      { day: "2026-12-20", p75: 950 },
      { day: "2026-12-21", p75: 850 },
    ],
    "web.lcp": [
      { day: "2026-12-20", p75: null },
      { day: "2026-12-21", p75: 210 },
    ],
  },
  startup: [
    { type: "warm", ...stat },
    { type: "cold", ...stat, p75: 1200 },
  ],
  screens: [
    { screen: "Home", ...stat },
    { screen: "Checkout", ...stat, p75: 640 },
  ],
};
const brief = (data: Performance) => readings(data).map((r) => [r.label, r.value]);

it("reads the cold start, the slowest screen and how many requests failed, weighted by volume", () => {
  expect(brief(perf)).toEqual([
    ["Cold start", "1.20 s"],
    ["LCP (web)", "200 ms"],
    ["Slowest screen", "640 ms"],
    ["HTTP requests", "400"],
    ["Requests that failed", "2.0%"],
  ]);
});

it("leaves out what the app does not report, and falls back to every startup", () => {
  expect(brief({ ...perf, http: [], startup: undefined, screens: undefined, metrics: perf.metrics.slice(0, 1) })).toEqual([
    ["App startup", "900 ms"],
  ]);
  expect(readings({ metrics: [], http: [], trends: {} })).toEqual([]);
});

it("draws every trend on the same days, with one file for each", async () => {
  const trace = {
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    name: "app.start",
    startedAt: 0,
    durationMs: 5,
    spans: 1,
    errors: 0,
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/performance")) return Response.json(perf);
    if (url.includes("/traces?")) return Response.json({ traces: [trace] });
    return Response.json({ message: "Trace not found" }, { status: 404 });
  });
  render(<PerformanceTab app={app} days={2} sub={[]} reloadApp={() => {}} />);
  await screen.findByRole("img", { name: /Speed per day: App startup, LCP \(web\)/ });
  const speed = within(screen.getByRole("heading", { name: "Speed per day" }).closest("section") as HTMLElement);
  expect(speed.getByRole("button", { name: /App startup/ })).toBeTruthy();
  expect(speed.getByRole("button", { name: /LCP/ })).toBeTruthy();
  fireEvent.click(speed.getByRole("button", { name: "Show table" }));
  expect(speed.getAllByRole("row")[1]?.textContent).toBe("2026-12-20950 ms—");

  // A trace that cannot be loaded says so in its own place, and closing it returns to the table.
  const row = (await screen.findByText("App startup", { selector: "td" })).closest("tr") as HTMLElement;
  row.focus();
  fireEvent.keyDown(row, { key: "Enter" });
  const detail = within(await screen.findByRole("region", { name: "Trace detail" }));
  expect(document.activeElement).toBe(detail.getByRole("heading"));
  expect((await detail.findByRole("alert")).textContent).toContain("Trace not found");
  fireEvent.click(detail.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(row);
});
