// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";
import type { AttributionReport } from "../src/tabs/Attribution.tsx";

afterEach(() => {
  cleanup();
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

const show = (respond: (url: string) => AttributionReport) => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(String(url));
    return String(url).includes("/attribution")
      ? Response.json(respond(String(url)))
      : Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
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
  fireEvent.change(screen.getByRole("textbox", { name: "Conversion event (optional)" }), {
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
  vi.stubGlobal("fetch", async (url: string) =>
    String(url).includes("/attribution")
      ? Response.json(report())
      : Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} }),
  );
  render(<SpanishView appId="demo" tab="attribution" sub={[]} />);
  const table = await screen.findByRole("region", { name: "Campañas" });
  expect(within(table).getByText("Fuente desconocida")).toBeTruthy();
  expect(within(table).getByText("Directo o sin atribuir")).toBeTruthy();
  expect(screen.getByText("Cómo funciona la atribución")).toBeTruthy();
});
