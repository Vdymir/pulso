// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { ExperimentsTab, type ExperimentResult } from "../src/tabs/Experiments.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const rows: ExperimentResult[] = [
  {
    variant: "a",
    users: 20,
    converted: 2,
    rate: 0.1,
    low: 0.03,
    high: 0.3,
    revenue: 0,
    arpu: 0,
    crossovers: 0,
    isControl: false,
  },
  { variant: "control", users: 20, converted: 1, rate: 0.05, low: 0.01, high: 0.24, revenue: 0, arpu: 0, isControl: true },
];
rows[0]!.vsControl = {
  control: "control",
  difference: 0.05,
  low: -0.12,
  high: 0.22,
  relativeLift: 1,
  significant: false,
  lowSample: true,
  arpuDifference: 0,
  arpuLow: 0,
  arpuHigh: 0,
};
rows[1]!.vsControl = null;

it("sends the run boundaries and shows each variant against the control", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(String(url));
    return Response.json(rows);
  });
  render(<ExperimentsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  fireEvent.change(screen.getByLabelText("Flag"), { target: { value: "paywall" } });
  fireEvent.change(screen.getByLabelText("Conversion event"), { target: { value: "buy" } });
  fireEvent.change(screen.getByLabelText("Run start"), { target: { value: "2026-12-01T00:00" } });
  fireEvent.change(screen.getByLabelText("Conversion window in hours"), { target: { value: "48" } });
  fireEvent.click(screen.getByText("Compare"));
  const versus = await screen.findByTestId("versus-a");
  const query = new URL(urls[0] as string, "http://x").searchParams;
  expect(query.get("key")).toBe("paywall");
  expect(query.get("start")).toBe(new Date("2026-12-01T00:00").toISOString());
  expect(query.get("windowHours")).toBe("48");
  expect(query.has("end")).toBe(false);
  expect(versus.textContent).toContain("a vs. control");
  expect(versus.textContent).toContain("Low sample");
  expect(versus.textContent).toContain("no clear difference");
  expect(screen.queryByTestId("versus-control")).toBeNull();
});
