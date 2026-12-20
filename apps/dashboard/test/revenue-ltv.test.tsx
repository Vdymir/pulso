// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Ltv, LtvRow, Revenue } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const MARKS = [0, 1, 7, 14, 30, 60, 90, 180, 365];

const row = (key: string, users: number, reached: number[], perUser: number[]): LtvRow => ({
  key,
  users,
  payingUsers: 1,
  payingConversion: 1 / users,
  netRevenue: 10,
  arpu: 10 / users,
  arppu: 10,
  marks: MARKS.map((day, i) => ({
    day,
    users: reached[i] ?? 0,
    complete: (reached[i] ?? 0) === users,
    netRevenue: (reached[i] ?? 0) > 0 ? (perUser[i] ?? 0) * (reached[i] ?? 0) : 0,
    revenuePerUser: (reached[i] ?? 0) > 0 ? (perUser[i] ?? 0) : null,
    payingUsers: 1,
  })),
});

const ltv = (over: Partial<Ltv> = {}): Ltv => ({
  group: "week",
  from: "2026-06-22",
  to: "2026-12-20",
  cohort: null,
  marks: MARKS,
  computedAt: 0,
  revenueData: { connected: true, productionEvents: 3, lastEventAt: 1, excludedBeforeFirstSeen: 0 },
  total: row("all", 3, [3, 3, 2], [1, 2, 4]),
  groups: [row("2026-11-02", 2, [2, 2, 2], [1, 2, 4]), row("2026-12-14", 1, [1, 1], [1, 3])],
  ...over,
});

const revenue = {
  kpis: { netRevenue: 10, payingUsers: 1 },
  daily: [],
  byProduct: [],
  byStore: [],
  byCountry: [],
  byPlatform: [],
  recent: [{ id: "r1", type: "INITIAL_PURCHASE", ts: 1, price_usd: 10 }],
} as unknown as Revenue;

const show = (report: (url: string) => Ltv, cohorts: unknown[] = []) => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    paths.push(path);
    if (path.includes("/revenue/ltv")) return Response.json(report(path));
    if (path.includes("/revenue")) return Response.json(revenue);
    if (path.includes("/cohorts")) return Response.json(cohorts);
    return Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
  render(<AppView appId="demo" tab="revenue" sub={[]} />);
  return paths;
};

it("shows LTV by cohort with denominators and hatched incomplete cells", async () => {
  const paths = show(() => ltv());
  const section = (await screen.findByRole("heading", { name: "LTV by cohort" })).closest("section") as HTMLElement;
  const table = await within(section).findByRole("table");
  // Only marks that some user reached: D0, D1 and D7.
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Group", "Users", "Paying", "ARPU", "D0", "D1", "D7"]);
  const rows = within(table).getAllByRole("row");
  expect(rows[1]?.textContent).toContain("All users");
  // The total reached D7 with 2 of 3 users: hatched and with its denominator.
  const total = within(rows[1] as HTMLElement).getAllByRole("cell");
  expect(total[6]?.className).toBe("ltv-immature");
  expect(total[6]?.textContent).toBe("$4.002/3");
  // The December week has not reached D7 at all.
  const december = within(rows[3] as HTMLElement).getAllByRole("cell");
  expect(december[0]?.textContent).toContain("week of");
  expect(december[6]?.className).toBe("ltv-none");
  expect(paths.some((p) => /\/api\/apps\/demo\/revenue\/ltv\?group=week&from=\d{4}-\d{2}-\d{2}$/.test(p))).toBe(true);
  // Window labels read naturally, and the chart says it draws only the largest groups.
  const windows = within(section).getByRole("combobox", { name: "First seen in" }).querySelectorAll("option");
  expect([...windows].map((o) => o.textContent)).toEqual([
    "First seen in the last 90 days",
    "First seen in the last 180 days",
    "First seen in the last year",
    "First seen in the last 2 years",
  ]);
  expect(section.textContent).toContain("for all users and the 5 largest groups; the table lists every group");
});

it("restricts to a saved cohort and changes the grouping", async () => {
  const paths = show(
    (url) => ltv({ group: url.includes("group=platform") ? "platform" : "week" }),
    [{ id: "c1", name: "Pro users" }],
  );
  const section = (await screen.findByRole("heading", { name: "LTV by cohort" })).closest("section") as HTMLElement;
  await within(section).findByRole("table");
  fireEvent.change(within(section).getByRole("combobox", { name: "Cohort" }), { target: { value: "c1" } });
  fireEvent.change(within(section).getByRole("combobox", { name: "Group by" }), { target: { value: "platform" } });
  expect((await within(section).findAllByText("2026-11-02")).length).toBeGreaterThan(0);
  expect(paths.some((p) => p.includes("group=platform") && p.endsWith("&cohort=c1"))).toBe(true);
});

it("says when revenue is unknown instead of zero", async () => {
  show(() =>
    ltv({
      revenueData: { connected: false, productionEvents: 0, lastEventAt: null, excludedBeforeFirstSeen: 0 },
      total: { ...row("all", 3, [3], [0]), netRevenue: null, arpu: null },
    }),
  );
  expect(await screen.findByText(/revenue is unknown/)).toBeTruthy();
});
