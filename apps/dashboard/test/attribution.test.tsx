// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";
import { forgetReports } from "../src/report-cache.ts";
import type { AttributionReport } from "../src/tabs/Attribution.tsx";
import type { ConversionLine, ConversionReport } from "../src/tabs/CampaignConversion.tsx";

afterEach(() => {
  cleanup();
  // The shared AppView can show a previous campaign with the same name but no conversion goal.
  forgetReports();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

const report = (over: Partial<AttributionReport> = {}): AttributionReport => ({
  model: "first_user",
  by: "source",
  goal: null,
  total: 10,
  attributed: 6,
  rows: [
    { value: "newsletter", count: 4, converted: null, rate: null },
    { value: null, count: 1, converted: null, rate: null },
    { value: "Partner-Forum", count: 1, converted: null, rate: null },
  ],
  otherRows: 0,
  unattributed: { count: 4, converted: null, rate: null },
  ...over,
});

const line = (over: Partial<ConversionLine> = {}): ConversionLine => ({
  users: 40,
  sessions: null,
  converters: 10,
  conversion: { rate: 0.25, low: 0.142, high: 0.401 },
  convertedSessions: null,
  sessionConversion: null,
  revenue: 120,
  payingUsers: 3,
  revenuePerUser: 3,
  smallSample: false,
  ...over,
});

const conversion = (over: Partial<ConversionReport> = {}): ConversionReport => ({
  model: "first_user",
  goal: "purchase",
  windowDays: 30,
  minUsers: 30,
  revenueTracked: true,
  total: 100,
  attributed: 52,
  converted: 20,
  conversion: { rate: 0.2, low: 0.133, high: 0.289 },
  rows: [
    { source: "newsletter", medium: "email", campaign: "spring", ...line() },
    { source: "ads", medium: null, campaign: null, ...line({ users: 12, converters: 1, smallSample: true, revenue: 0 }) },
  ],
  otherRows: 0,
  unattributed: line({ users: 48, converters: 9, conversion: { rate: 0.1875, low: 0.1, high: 0.32 } }),
  ...over,
});

/** Answers the dashboard's requests: the two attribution reports, the event list and the app. */
const respondWith = (report: (url: string) => AttributionReport, conversionReport: (url: string) => ConversionReport) => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    paths.push(path);
    if (path.includes("/attribution/conversion")) return Response.json(conversionReport(path));
    if (path.includes("/attribution")) return Response.json(report(path));
    if (path.includes("/events")) return Response.json({ track: [{ name: "purchase" }, { name: "campaign_open" }], screen: [] });
    return Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
  return paths;
};

const show = (respond: (url: string) => AttributionReport, conversionReport = (_: string) => conversion({ goal: null })) => {
  const paths = respondWith(respond, conversionReport);
  render(<AppView appId="demo" tab="attribution" sub={[]} />);
  return paths;
};

it("shows first-user attribution with unknown sources and unattributed users kept", async () => {
  const paths = show(() => report());
  const table = await screen.findByRole("region", { name: "Campaigns" });
  const rows = within(table).getAllByRole("row");
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining("Source"),
    expect.stringContaining("newsletter"),
    expect.stringContaining("Unknown source"),
    expect.stringContaining("Partner-Forum"),
    expect.stringContaining("Direct or unattributed"),
  ]);
  expect(rows[1]?.textContent).toContain("40.0%");
  expect(screen.getByText("From a campaign").parentElement?.textContent).toContain("60.0%");
  expect(paths.some((p) => p.endsWith("/api/apps/demo/attribution?days=30&model=first_user&by=source"))).toBe(true);
});

it("switches to session attribution, groups by campaign and adds a conversion goal", async () => {
  const paths = show((url) => {
    const q = new URL(url, "http://x.invalid").searchParams;
    return report({
      model: q.get("model") as AttributionReport["model"],
      by: q.get("by") as AttributionReport["by"],
      goal: q.get("goal"),
      rows: [{ value: "spring", count: 6, converted: 3, rate: 0.5 }],
      unattributed: { count: 4, converted: 1, rate: 0.25 },
    });
  });
  await screen.findByRole("region", { name: "Campaigns" });
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "session" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Group by" }), { target: { value: "campaign" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Conversion event (optional)" }), {
    target: { value: "purchase" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  const row = await screen.findByText("spring");
  expect(row.closest("tr")?.textContent).toContain("50.0%");
  expect(screen.getByRole("columnheader", { name: "Conversion" })).toBeTruthy();
  expect(paths.some((p) => p.endsWith("model=session&by=campaign&goal=purchase"))).toBe(true);
});

it("is translated into Spanish", async () => {
  localStorage.setItem("pulso:language", "es");
  const { AppView: SpanishView } = await import("../src/AppView.tsx");
  respondWith(
    () => report(),
    () => conversion(),
  );
  render(<SpanishView appId="demo" tab="attribution" sub={[]} />);
  const table = await screen.findByRole("region", { name: "Campañas" });
  expect(within(table).getByText("Fuente desconocida")).toBeTruthy();
  expect(within(table).getByText("Directo o sin atribuir")).toBeTruthy();
  expect(screen.getByText("Cómo funciona la atribución")).toBeTruthy();
  const conversionTable = await screen.findByRole("region", { name: "Conversión e ingresos por campaña" });
  expect(within(conversionTable).getByText("muestra pequeña")).toBeTruthy();
  expect(within(conversionTable).getByRole("columnheader", { name: "Conversión (IC 95 %)" })).toBeTruthy();
});

it("shows conversion and revenue per campaign with counts, intervals and small-sample hints", async () => {
  const paths = show(
    () => report({ goal: "purchase" }),
    () => conversion(),
  );
  const table = await screen.findByRole("region", { name: "Conversion and revenue by campaign" });
  await within(table).findByText("newsletter / email / spring");
  const rows = within(table).getAllByRole("row");
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining("Source / medium / campaign"),
    expect.stringContaining("newsletter / email / spring"),
    expect.stringContaining("ads / — / —"),
    expect.stringContaining("Direct or unattributed"),
  ]);
  expect(rows[1]?.textContent).toContain("10 / 40");
  expect(rows[1]?.textContent).toContain("25.0%");
  expect(rows[1]?.textContent).toContain("14.2%–40.1%");
  expect(rows[1]?.textContent).toContain("+5.0 pp");
  expect(rows[1]?.textContent).toContain("$120.00");
  expect(rows[1]?.textContent).not.toContain("small sample");
  expect(rows[2]?.textContent).toContain("small sample");
  expect(table.textContent).toContain("20 of 100 new users reached purchase (20.0%).");
  expect(within(table).queryByRole("columnheader", { name: "Sessions" })).toBeNull();
  expect(paths.some((p) => p.endsWith("/attribution/conversion?days=30&model=first_user"))).toBe(true);

  // The goal picker offers tracked events, without the campaign event itself.
  const options = [...document.querySelectorAll("datalist option")].map((o) => (o as HTMLOptionElement).value);
  expect(options).toEqual(["purchase"]);
});

it("switches the conversion report to sessions and a window, and says when revenue is missing", async () => {
  const paths = show(
    () => report(),
    (url) => {
      const q = new URL(url, "http://x.invalid").searchParams;
      const session = q.get("model") === "session";
      return conversion({
        model: session ? "session" : "first_user",
        windowDays: q.get("windowDays") ? Number(q.get("windowDays")) : session ? null : 30,
        revenueTracked: false,
        conversion: { rate: 0.1, low: 0.05, high: 0.2 },
        rows: [
          {
            source: "ads",
            medium: "cpc",
            campaign: "brand",
            ...line({
              sessions: 50,
              convertedSessions: 5,
              sessionConversion: { rate: 0.1, low: 0.04, high: 0.21 },
              revenue: null,
              payingUsers: null,
              revenuePerUser: null,
            }),
          },
        ],
        unattributed: line({ users: 0, converters: 0, conversion: null, sessions: 0, smallSample: true, revenue: null }),
      });
    },
  );
  await screen.findByRole("region", { name: "Conversion and revenue by campaign" });
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "session" } });
  const table = screen.getByRole("region", { name: "Conversion and revenue by campaign" });
  // The window sits above both tables and applies to both, so they count the same conversions.
  expect(screen.getByRole("combobox", { name: "Window" })).toHaveProperty("value", "");
  fireEvent.change(screen.getByRole("combobox", { name: "Window" }), { target: { value: "7" } });
  await waitFor(() =>
    expect(paths.some((p) => p.endsWith("/attribution/conversion?days=30&model=session&windowDays=7"))).toBe(true),
  );
  expect(paths.some((p) => p.endsWith("/attribution?days=30&model=session&by=source&windowDays=7"))).toBe(true);
  await within(table).findByRole("columnheader", { name: "Sessions" });
  const row = within(table).getByText("ads / cpc / brand").closest("tr");
  expect(row?.textContent).toContain("5 / 50");
  expect(row?.textContent).toContain("10.0%");
  expect(row?.textContent).toContain("21.0%0.0 pp");
  expect(table.textContent).toContain("No production revenue from RevenueCat yet");
  // An empty unattributed row shows no rate rather than 0 %, and no small-sample badge.
  const empty = within(table).getByText("Direct or unattributed").closest("tr");
  expect(empty?.textContent).not.toContain("small sample");
  expect(empty?.textContent).not.toContain("0.0%");
});
