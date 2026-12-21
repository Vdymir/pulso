// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppInfo, Revenue } from "../src/api.ts";
import "../src/AppView.tsx";
import { countryName, RevenueTab, transactionType } from "../src/tabs/Revenue.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const DAY = 86_400_000;
const app = {
  id: "demo",
  name: "Demo",
  publicKey: "pk_demo",
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
} as AppInfo;

const transaction = (i: number, extra: Partial<Revenue["recent"][number]> = {}) =>
  ({
    id: `t${i}`,
    type: "RENEWAL",
    app_user_id: `u${i}`,
    user_key: null,
    product_id: "pro_monthly",
    period_type: "NORMAL",
    store: "APP_STORE",
    environment: "PRODUCTION",
    price_usd: 7.99,
    country: "MX",
    cancel_reason: null,
    ts: Date.now() - i * 60_000,
    ...extra,
  }) as Revenue["recent"][number];

/** $20 a day in the last 8 days and $10 before, with one refund of $5 yesterday. */
const revenue = (days: number, over: Partial<Revenue> = {}): Revenue =>
  ({
    kpis: {
      grossRevenue: 140,
      refunds: -5,
      netRevenue: 135,
      proceeds: 100,
      mrr: 50,
      arr: 600,
      activeSubscriptions: 9,
      activeTrials: 2,
      billingIssues: 1,
      cancelledButActive: 3,
      atRiskMrr: 12,
      newPaidSubscriptions: 4,
      trialsStarted: 6,
      trialConversions: 2,
      churned: 1,
      payingUsers: 5,
      arpu: 1,
      arppu: 27,
      payerConversion: 0.2,
      payersWithCrashes: 2,
    },
    daily: Array.from({ length: days }, (_, i) => ({
      day: new Date(Date.now() - (days - 1 - i) * DAY).toISOString().slice(0, 10),
      revenue: days - i > 8 ? 10 : 20,
      refunds: days - i === 2 ? -5 : 0,
    })),
    byProduct: [{ product: "pro_monthly", revenue: 140, transactions: 7 }],
    byStore: [{ key: "PLAY_STORE", revenue: 140 }],
    byCountry: [
      { key: "MX", revenue: 100 },
      { key: "Unknown", revenue: 40 },
    ],
    byPlatform: [{ key: "No usage data", revenue: 140 }],
    recent: [
      transaction(0, { type: "BILLING_ISSUE", price_usd: null }),
      ...Array.from({ length: 13 }, (_, i) => transaction(i + 1)),
    ],
    ...over,
  }) as Revenue;

const show = ({ over, usedFrom = 0 }: { over?: Partial<Revenue>; usedFrom?: number } = {}) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, "https://example.invalid");
    asked.push(url.pathname + url.search);
    const days = Number(url.searchParams.get("days"));
    if (url.pathname.endsWith("/revenue")) {
      const answer = revenue(days, over);
      return Response.json({ ...answer, daily: answer.daily.map((d, i) => (i >= usedFrom ? d : { ...d, revenue: 0 })) });
    }
    if (url.pathname.endsWith("/overview"))
      return Response.json({
        daily: revenue(days).daily.map((d, i) => ({ day: d.day, users: i >= usedFrom ? 1 : 0, sessions: 0 })),
      });
    return Response.json({}, { status: 404 });
  });
  render(<RevenueTab app={app} days={7} sub={[]} reloadApp={() => {}} />);
  return asked;
};

it("names countries and refunds, and keeps what it does not know", () => {
  expect([countryName("MX"), countryName("Unknown"), countryName("")]).toEqual(["Mexico", "Unknown", ""]);
  expect(transactionType(transaction(1, { type: "CANCELLATION", price_usd: -7.99, cancel_reason: "CUSTOMER_SUPPORT" }))).toBe(
    "Refund (CUSTOMER_SUPPORT)",
  );
  expect(transactionType(transaction(1, { type: "CANCELLATION", price_usd: 0 }))).toBe("Cancellation");
  expect(transactionType(transaction(1, { type: "SOMETHING_NEW" }))).toBe("SOMETHING_NEW");
});

it("compares net revenue, refunds included, with the days before", async () => {
  const asked = show();
  const summary = within(await screen.findByRole("region", { name: "Summary" }));
  // 7 days of $20 less $5, against 7 days of $10.
  await waitFor(() => expect(summary.getByText("Net revenue").parentElement?.textContent).toContain("↑ 93%"));
  expect(summary.getByText("1 billing issue, 3 canceled")).toBeTruthy();
  expect(summary.getByText("$600.00 a year")).toBeTruthy();
  expect(asked).toContain("/api/apps/demo/revenue?days=15");
  // Refunds are shown as an amount, with their weight on sales.
  expect(screen.getByText("3.6% of sales")).toBeTruthy();
});

it("shows no change when the app was not in use for the whole previous period", async () => {
  const asked = show({ usedFrom: 5 });
  const summary = within(await screen.findByRole("region", { name: "Summary" }));
  await waitFor(() => expect(asked).toContain("/api/apps/demo/overview?days=15"));
  await new Promise((done) => setTimeout(done, 20));
  expect(summary.getByText("Net revenue").parentElement?.textContent).toContain("after refunds");
});

it("lists where sales come from in tabs and always offers the four files", async () => {
  show();
  const section = within((await screen.findByRole("heading", { name: "Where it comes from" })).closest("section") as HTMLElement);
  expect(section.getByRole("tabpanel").textContent).toContain("Mexico$100.00");
  fireEvent.click(section.getByRole("tab", { name: "Store" }));
  expect(section.getByRole("tabpanel").textContent).toContain("Play Store");
  fireEvent.keyDown(section.getByRole("tab", { name: "Store" }), { key: "ArrowLeft" });
  expect(section.getByRole("tab", { name: "Platform" }).getAttribute("aria-selected")).toBe("true");
  expect(section.getByRole("tabpanel").textContent).toContain("No usage data");
  for (const name of ["By product", "By platform", "By store", "By country"])
    expect(section.getByRole("button", { name: new RegExp(name) })).toBeTruthy();
});

it("shows ten transactions first and reloads everything with the sandbox", async () => {
  const asked = show();
  const section = within((await screen.findByRole("heading", { name: "Recent transactions" })).closest("section") as HTMLElement);
  expect(section.getAllByRole("row")).toHaveLength(11);
  expect(section.getByText("Billing issue").className).toContain("watch");
  fireEvent.click(section.getByRole("button", { name: "Show 4 more" }));
  expect(section.getAllByRole("row")).toHaveLength(15);
  fireEvent.click(section.getByRole("checkbox", { name: "Include sandbox" }));
  await waitFor(() => expect(asked).toContain("/api/apps/demo/revenue?days=7&sandbox=1"));
  await waitFor(() => expect(asked).toContain("/api/apps/demo/revenue?days=15&sandbox=1"));
});

it("opens with the connection steps when there are no purchases", async () => {
  const asked = show({ over: { recent: [] } });
  await screen.findByRole("heading", { name: "Connect RevenueCat" });
  expect(screen.getByText("https://example.invalid/hook")).toBeTruthy();
  expect(screen.getByText(/Ask an admin to set up the webhook/)).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Include sandbox" })).toBeTruthy();
  expect(asked).toEqual(["/api/apps/demo/revenue?days=7"]);
});
