// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Performance, PerformanceReleases } from "../src/api.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

const stat = { count: 80, p50: 900, p75: 1000, p95: 1400 };
const perf: Performance = {
  metrics: [
    { name: "screen.load", unit: "ms", ...stat },
    { name: "app.start", unit: "ms", ...stat },
    { name: "bundle.size", unit: "bytes", ...stat },
  ],
  http: [],
  trends: {},
};
type Release = PerformanceReleases["platforms"][number]["releases"][number];
const release = (version: string, over: Partial<Release>): Release => ({
  version,
  source: "process",
  users: 40,
  samples: 80,
  p50: 900,
  p75: 1000,
  p95: 1400,
  firstSeen: 0,
  lastSeen: 0,
  comparison: { baseline: null, verdict: "baseline", change: null },
  updates: [],
  ...over,
});
const { version: _, updates: __, ...measured } = release("", {});
const answer = (metric: string): PerformanceReleases => ({
  metric,
  thresholds: { minUsers: 30, minChange: 0.05 },
  sampled: false,
  platforms: [
    {
      platform: "ios",
      samples: 240,
      regressions: 1,
      releases:
        metric === "app.start"
          ? [
              release("2.1.0", {
                p75: 1500,
                comparison: { baseline: "2.0.0", verdict: "regressed", change: 0.5 },
                updates: [
                  {
                    ...measured,
                    updateId: "7d2a94e8-1f3b-4b67-8c0d-52e6b1a9f431",
                    comparison: { baseline: "0b6f1c52-6d0e-4c55-9a53-3f1f5c7a2e10", verdict: "improved", change: -0.2 },
                  },
                ],
              }),
              release("2.0.0", { comparison: { baseline: "1.0.0", verdict: "incomparable", change: null } }),
              release("1.0.0", { source: "sdk_init" }),
            ]
          : [release("9.9.9", { source: null })],
    },
  ],
});

const show = async (lang: "en" | "es", failing = false) => {
  localStorage.setItem("pulso:language", lang);
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/performance/releases"))
      return failing
        ? Response.json({ error: "boom" }, { status: 500 })
        : Response.json(answer(url.searchParams.get("name") ?? ""));
    if (url.pathname.endsWith("/performance")) return Response.json(perf);
    if (url.pathname.endsWith("/traces")) return Response.json({ traces: [] });
    return Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
  const { AppView } = await import("../src/AppView.tsx");
  render(<AppView appId="demo" tab="performance" sub={[]} />);
  const title = await screen.findByRole("heading", { name: lang === "en" ? "By version" : "Por versión" });
  return within(title.closest("section") as HTMLElement);
};
const rows = (section: ReturnType<typeof within>) =>
  section
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent);

it("compares versions, puts the updates under theirs and says when a comparison is not possible", async () => {
  const section = await show("en");
  await section.findByText("2.1.0");
  expect(rows(section)).toEqual([
    expect.stringMatching(/^2\.1\.0iOS4080 samples.*1\.50 s.*\+50.*%Slowervs 2\.0\.0$/),
    expect.stringMatching(/^Update 7d2a94e8of 2\.1\.0.*−20.*%Fastervs 0b6f1c52$/),
    expect.stringMatching(/^2\.0\.0iOS.*—Not comparablevs 1\.0\.0$/),
    expect.stringMatching(/^1\.0\.0iOS.*—Baseline$/),
  ]);
  expect(section.getByText(/from a different moment/)).toBeTruthy();
});

it("starts with app.start and changes to another time measurement", async () => {
  const section = await show("en");
  await section.findByText("2.1.0");
  const select = section.getByRole("combobox", { name: "Measurement" }) as HTMLSelectElement;
  // Only times: for a size or a count, higher is not always worse.
  expect([select.value, ...[...select.options].map((o) => o.value)]).toEqual(["app.start", "screen.load", "app.start"]);
  fireEvent.change(select, { target: { value: "screen.load" } });
  expect(await section.findByText("9.9.9")).toBeTruthy();
  expect(section.queryByText("2.1.0")).toBeNull();
});

it("shows the comparison in Spanish", async () => {
  const section = await show("es");
  expect(await section.findByText("Más lenta")).toBeTruthy();
  expect(section.getByText("frente a 2.0.0")).toBeTruthy();
});

it("keeps the rest of the tab when the comparison fails", async () => {
  const section = await show("en", true);
  expect((await section.findByRole("alert")).textContent).toContain("Retry");
  expect(screen.getByRole("heading", { name: "Metrics" })).toBeTruthy();
});
