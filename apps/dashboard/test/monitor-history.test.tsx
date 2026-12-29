// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { Monitor, MonitorBucket, MonitorCertificate, MonitorHistory } from "../src/api.ts";
import { History } from "../src/tabs/services/History.tsx";
import { certificateNeedsLook, certificateText, changeText, shareText, spanText } from "../src/tabs/services/text.ts";

const HOUR = 3_600_000;
/** 23:00 and midnight of UTC, whatever the time zone of the machine is. */
const START = Date.UTC(2026, 11, 28, 23);
const bucket = (next: Partial<MonitorBucket> = {}): MonitorBucket => ({
  start: START,
  upMs: HOUR,
  downMs: 0,
  inconclusiveMs: 0,
  pausedMs: 0,
  unobservedMs: 0,
  checks: { ok: 60, failed: 0, inconclusive: 0 },
  reasons: {},
  p50: 84,
  p95: 1_200,
  ...next,
});
const certificate: MonitorCertificate = {
  valid: true,
  problem: null,
  validFrom: START,
  validTo: START + 90 * 24 * HOUR,
  daysLeft: 90,
  redirects: 0,
  checkedAt: START,
  since: START,
};
const monitor = { id: "m1", name: "Health", checkedAt: START, nextCheckAt: START, certificate } as Monitor;

let history: MonitorHistory;
let asked: string[];
beforeEach(() => {
  const { start: _, ...totals } = bucket({
    upMs: HOUR,
    downMs: 60_000,
    unobservedMs: 50 * 60_000,
    pausedMs: 9 * 60_000,
    checks: { ok: 60, failed: 1, inconclusive: 0 },
    reasons: { timeout: 1 },
  });
  history = {
    days: 7,
    keptDays: 90,
    from: START,
    to: START + 2 * HOUR,
    bucketHours: 1,
    target: 2,
    targets: [{ target: 2, from: START, to: START + 2 * HOUR }],
    totals: { ...totals, availability: 0.99999, availabilityMissing: null, coverage: 0.508 },
    buckets: [
      bucket(),
      bucket({
        start: START + HOUR,
        upMs: 0,
        downMs: 60_000,
        unobservedMs: 50 * 60_000,
        pausedMs: 9 * 60_000,
        checks: { ok: 0, failed: 1, inconclusive: 0 },
        reasons: { timeout: 1 },
        p50: null,
        p95: null,
      }),
    ],
    changes: [{ id: 1, at: START, kind: "state", from: "unknown", to: "up" }],
    omittedChanges: 0,
  };
  asked = [];
  vi.stubGlobal("fetch", async (input: string) => {
    asked.push(String(input));
    return Response.json(history);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = (next: Partial<Monitor> = {}) => render(<History base="/api/apps/app" monitor={{ ...monitor, ...next }} />);

it("says the coverage next to the availability, and never rounds it up to 100%", async () => {
  show();
  expect((await screen.findByText("Availability")).closest("div")!.textContent).toBe(
    "Availability99.999% 50.8% of the time observed",
  );
  expect(screen.getByText("Time down").closest("div")!.textContent).toContain("1 of 61 checks failed");
  expect(screen.getByText(/counts neither as up nor as down/).textContent).toContain("50 min not observed");
  expect(screen.getByText(/Valid, expires in 90 days/)).toBeTruthy();
  cleanup();
  history.totals = { ...history.totals, availability: null, availabilityMissing: "few_checks" };
  show();
  const missing = (await screen.findByText("Availability")).closest("div")!.textContent;
  expect(missing).toBe("Availability— Too few checks to say it. 50.8% of the time observed");
});

it("reads each hour of UTC aloud with the arrow keys, and has a table with everything", async () => {
  show();
  const chart = await screen.findByRole("img", { name: /Chart of Down, Unknown, Paused/ });
  fireEvent.keyDown(chart, { key: "End" });
  // The tooltip says the same time without the figures.
  const spoken = screen.getByText(/^Dec 29, 00:00 UTC: /).textContent;
  expect(spoken).toMatch(/Down 1\.6%, Unknown 83\.3%, Paused 15%/);
  expect(screen.getByRole("img", { name: /Chart of p50, p95/ })).toBeTruthy();
  expect(screen.getByRole("img", { name: /Chart of No answer in time/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show table" }));
  const row = screen.getByText("Dec 29, 00:00 UTC").closest("tr")!;
  expect(within(row).getByText("No answer in time: 1")).toBeTruthy();
  expect(within(row).getByText("50 min")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download CSV: History of Health" })).toBeTruthy();
});

it("changes the period, within what the server keeps", async () => {
  show();
  const group = await screen.findByRole("group", { name: "Period of the history" });
  await waitFor(() => expect(within(group).queryByRole("button", { name: "1 year" })).toBeNull());
  expect(within(group).getByRole("button", { name: "7 days" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(group).getByRole("button", { name: "90 days" }));
  await waitFor(() => expect(asked.at(-1)).toContain("/api/apps/app/monitors/m1/history?days=90&at="));
});

it("tells apart what the monitor asked for before", async () => {
  history.targets.push({ target: 1, from: START - HOUR, to: START });
  show();
  const select = await screen.findByLabelText("What it asked for");
  expect(screen.getByText(/Each part is told apart/)).toBeTruthy();
  fireEvent.change(select, { target: { value: "1" } });
  await waitFor(() => expect(asked.at(-1)).toContain("target=1"));
  fireEvent.change(select, { target: { value: "2" } });
  await waitFor(() => expect(asked.at(-1)).not.toContain("target="));
});

it("explains a period without checks and an error", async () => {
  history.buckets = [
    bucket({ upMs: 0, unobservedMs: HOUR, checks: { ok: 0, failed: 0, inconclusive: 0 }, p50: null, p95: null }),
  ];
  history.totals = { ...history.totals, ...history.buckets[0], reasons: {} };
  show({ certificate: null });
  expect(await screen.findByText("No check went well in this period.")).toBeTruthy();
  expect(screen.getByText("None in this period.")).toBeTruthy();
  expect(screen.queryByText(/Certificate/)).toBeNull();
  cleanup();
  vi.stubGlobal("fetch", async () => Response.json({ error: "boom" }, { status: 500 }));
  show();
  expect((await screen.findByRole("alert")).textContent).toBe("boom");
});

it("puts figures, certificates and changes in words", () => {
  expect([1, 0.999999, 0.5, 0.000001, 0, null].map((x) => shareText(x))).toEqual([
    "100%",
    "99.999%",
    "50%",
    "< 0.001%",
    "0%",
    "—",
  ]);
  expect([0, 999, 65_000, 7_500_000, 26 * HOUR, 24 * HOUR + 5_000].map(spanText)).toEqual([
    "0 s",
    "1 s",
    "1 min 5 s",
    "2 h 5 min",
    "1 d 2 h",
    "1 d",
  ]);
  const text = (next: Partial<MonitorCertificate>) => certificateText({ ...certificate, ...next });
  expect(text({ daysLeft: 1 })).toBe("Valid, expires in 1 day");
  expect(text({ valid: false, problem: "self_signed" })).toBe("It is signed by itself");
  expect(text({ valid: false, problem: "from_a_newer_server" })).toBe("from_a_newer_server");
  expect([90, 14, null].map((daysLeft) => certificateNeedsLook({ ...certificate, daysLeft }))).toEqual([false, true, false]);
  const change = { id: 1, at: START };
  expect(changeText({ ...change, kind: "target", target: 2, fields: ["url"] })).toBe(
    "Asks for something else from here on (url)",
  );
  expect(changeText({ ...change, kind: "interval", fromSeconds: 60, toSeconds: 3_600 })).toBe(
    "Checked every 1 h, and not every 1 min",
  );
  expect(changeText({ ...change, kind: "from_a_newer_server" })).toBe("from_a_newer_server");
});
