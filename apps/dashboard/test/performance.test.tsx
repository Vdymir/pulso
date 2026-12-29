// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Performance, TraceDetail, TraceSpan } from "../src/api.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const stat = { count: 2, p50: 100, p75: 120, p95: 400 };
const perf: Performance = {
  metrics: [{ name: "app.start", unit: "ms", ...stat }],
  http: [],
  trends: {},
  startup: [{ type: "cold", ...stat }],
  screens: [{ screen: "Checkout", ...stat }],
};
const span = (over: Partial<TraceSpan>): TraceSpan => ({
  spanId: "00f067aa0ba902b7",
  parentSpanId: null,
  name: "screen.load",
  offsetMs: 0,
  durationMs: 300,
  status: "ok",
  attrs: { screen: "Checkout" },
  platform: "ios",
  appVersion: "2.0.0",
  sessionId: null,
  ...over,
});
const detail: TraceDetail = {
  traceId: TRACE,
  startedAt: Date.now() - 60_000,
  durationMs: 300,
  spans: [
    span({}),
    span({
      spanId: "53995c3f42cd8ad8",
      parentSpanId: "00f067aa0ba902b7",
      name: "http.request",
      offsetMs: 100,
      durationMs: 150,
      status: "error",
      attrs: { method: "POST", host: "api.example.invalid", path: "/orders", status: 503 },
    }),
  ],
};

const show = async (lang: "en" | "es") => {
  localStorage.setItem("pulso:language", lang);
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    paths.push(path);
    if (path.includes("/performance")) return Response.json(perf);
    if (path.includes(`/traces/${TRACE}`)) return Response.json(detail);
    if (path.includes("/traces"))
      return Response.json({
        traces: [
          {
            traceId: TRACE,
            name: "screen.load",
            startedAt: detail.startedAt,
            durationMs: 300,
            spans: 2,
            errors: 1,
            platform: "ios",
            appVersion: "2.0.0",
          },
        ],
      });
    return Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
  const { AppView } = await import("../src/AppView.tsx");
  render(<AppView appId="demo" tab="performance" sub={[]} />);
  return paths;
};

it("shows startup types, screen loads and a trace waterfall with parent-child spans", async () => {
  const paths = await show("en");
  expect(await screen.findByRole("heading", { name: "Startup" })).toBeTruthy();
  expect(screen.getByText("Cold")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Screens" })).toBeTruthy();
  expect(screen.getAllByText("Checkout").length).toBeGreaterThan(0);

  fireEvent.click(await screen.findByText("Screen load", { selector: "td" }));
  const waterfall = await screen.findByRole("region", { name: "Trace detail" });
  const rows = within(waterfall).getAllByRole("listitem");
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining("Screen load"),
    expect.stringContaining("POST api.example.invalid/orders → 503"),
  ]);
  expect(rows[1]?.className).toBe("failed");
  expect((rows[1]?.querySelector(".waterfall-name") as HTMLElement).style.paddingLeft).toBe("16px");

  fireEvent.click(screen.getByRole("button", { name: "Slowest" }));
  await screen.findByRole("button", { name: "Slowest", pressed: true });
  expect(paths.some((p) => p.endsWith("/traces?days=30&sort=slow"))).toBe(true);
});

it("renders the performance view in Spanish", async () => {
  await show("es");
  expect(await screen.findByRole("heading", { name: "Arranque" })).toBeTruthy();
  expect(screen.getByText("En frío")).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Trazas" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Más lentas" })).toBeTruthy();
});

it("orders spans depth-first and treats orphans as roots", async () => {
  const { spanTree } = await import("../src/tabs/waterfall.tsx");
  const tree = spanTree([
    span({ spanId: "c", parentSpanId: "b", offsetMs: 20 }),
    span({ spanId: "a", offsetMs: 0 }),
    span({ spanId: "b", parentSpanId: "a", offsetMs: 10 }),
    span({ spanId: "o", parentSpanId: "missing", offsetMs: 5 }),
    span({ spanId: "s", parentSpanId: "s", offsetMs: 30 }),
  ]);
  expect(tree.map((t) => `${t.span.spanId}:${t.depth}`)).toEqual(["a:0", "b:1", "c:2", "o:0", "s:0"]);
});
