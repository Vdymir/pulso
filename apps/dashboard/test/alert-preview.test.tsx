// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AlertsState, Overview, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { estimate, previewable } from "../src/tabs/Alerts.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

type Day = Overview["daily"][number];
/** Days that end today, oldest first, each with 100 sessions unless told otherwise. */
const series = (count: number, change: (i: number) => Partial<Day> = () => ({})): Day[] =>
  Array.from({ length: count }, (_, i) => ({
    day: new Date(Date.now() - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10),
    users: 50,
    sessions: 100,
    crashed: 0,
    newUsers: 0,
    errors: 0,
    revenue: 10,
    ...change(i),
  }));

const crashFree = { kind: "crash_free", threshold: 98, windowHours: 24, minSessions: 100 } as const;

it("counts the days under a crash-free limit and leaves today out", () => {
  const daily = series(45, (i) => (i === 40 || i === 44 ? { crashed: 5 } : {}));
  const result = estimate(crashFree, daily);
  expect(result?.days).toHaveLength(30);
  expect(result?.days.at(-1)).toBe(daily[43]!.day);
  expect(result?.hits.filter(Boolean)).toHaveLength(1);
  expect(result?.values[result.hits.indexOf(true)]).toBe(95);
});

it("does not judge days without enough sessions, or before the app sent anything", () => {
  const quiet = estimate(
    crashFree,
    series(45, (i) => (i === 40 ? { sessions: 50, crashed: 25 } : {})),
  );
  expect(quiet?.values.filter((v) => v === null)).toHaveLength(1);
  expect(quiet?.hits.some(Boolean)).toBe(false);
  const silent = { users: 0, sessions: 0, revenue: 0 };
  const below = { kind: "metric", metric: "sessions", condition: "below", threshold: 10, windowHours: 24 } as const;
  const young = estimate(
    below,
    series(45, (i) => (i < 30 ? silent : {})),
  );
  expect(young?.values.filter((v) => v === null)).toHaveLength(16);
  expect(young?.hits.some(Boolean)).toBe(false);
});

it("adds up longer windows and compares changes with a week earlier", () => {
  const above = { kind: "metric", metric: "sessions", condition: "above", threshold: 199, windowHours: 48 } as const;
  expect(estimate(above, series(45))?.values.every((v) => v === 200)).toBe(true);
  expect(estimate(above, series(45))?.hits.every(Boolean)).toBe(true);
  const drops = {
    kind: "metric",
    metric: "revenue",
    condition: "drops",
    threshold: 50,
    windowHours: 24,
    minBaseline: 5,
  } as const;
  const sold = series(45, (i) => (i === 30 ? { revenue: 4 } : {}));
  const result = estimate(drops, sold)!;
  expect(result.limit).toBe(-50);
  expect(result.values[result.hits.indexOf(true)]).toBe(-60);
  // The week after the drop has no baseline to compare with.
  expect(result.values.filter((v) => v === null)).toHaveLength(1);
});

it("takes refunds off revenue, as the server does", () => {
  const below = { kind: "metric", metric: "revenue", condition: "below", threshold: 5, windowHours: 24 } as const;
  const result = estimate(
    below,
    series(45, (i) => (i === 40 ? { refunds: -8 } : {})),
  )!;
  expect(result.values[result.hits.indexOf(true)]).toBe(2);
  expect(result.hits.filter(Boolean)).toHaveLength(1);
});

it("says which rules daily totals cannot estimate", () => {
  const metric = { kind: "metric", condition: "above", threshold: 1, windowHours: 24 } as const;
  expect(previewable({ kind: "new_issue", fatalOnly: false })).toBe("kind");
  expect(previewable({ ...metric, metric: "active_users" })).toBe("kind");
  expect(previewable({ ...metric, metric: "events" })).toBe("kind");
  expect(previewable({ ...metric, metric: "errors", windowHours: 6 })).toBe("window");
  expect(previewable({ ...crashFree, windowHours: 6 })).toBe("yes");
  expect(estimate({ ...metric, metric: "events" }, series(45))).toBeNull();
});

const admin: Principal = {
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "admin",
  permissions: ["read", "manage"],
  appIds: null,
};
const state: AlertsState = {
  destinations: [
    { id: "slack", name: "Slack", type: "slack" },
    { id: "mail", name: "On-call", type: "email" },
  ],
  rules: [],
  deliveries: [],
};
const open = async (overview: () => Response) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url.includes("/overview")) return overview();
    if (url.endsWith("/alerts?locale=en")) return Response.json(state);
    if (url.includes("/release-health")) return Response.json({ platforms: [] });
    return Response.json({ id: "app_1", name: "Demo", publicKey: "pk_demo", createdAt: 0 });
  });
  render(
    <AccessProvider principal={admin}>
      <AppView appId="app_1" tab="alerts" sub={[]} />
    </AccessProvider>,
  );
  const button = await screen.findByRole("button", { name: "New rule" });
  button.focus();
  await act(async () => void fireEvent.click(button));
  return { asked, form: screen.getByRole("form", { name: "New alert rule" }), button };
};
const choose = (form: HTMLElement, name: RegExp | string, value: string) =>
  act(async () => void fireEvent.change(within(form).getByRole("combobox", { name }), { target: { value } }));

it("previews a crash-free rule as an estimate, and asks for data only then", async () => {
  const { asked, form } = await open(() => Response.json({ daily: series(45, (i) => (i > 40 && i < 44 ? { crashed: 3 } : {})) }));
  expect(form.textContent).toContain("This kind of rule has no preview");
  expect(asked.some((url) => url.includes("/overview"))).toBe(false);
  await choose(form, /Notify on/, "crash_free");
  fireEvent.change(within(form).getByRole("spinbutton", { name: "Threshold (%)" }), { target: { value: "98" } });
  expect(form.textContent).toContain("3 of 30 days below the line");
  expect(form.textContent).toContain("Estimated from the totals of complete days");
});

it("leaves the form alone when the preview fails, marks the field with a problem and gives focus back", async () => {
  const { form, button } = await open(() => Response.json({ error: "no" }, { status: 500 }));
  expect(document.activeElement).toBe(within(form).getByRole("combobox", { name: /Notify on/ }));
  await choose(form, /Notify on/, "crash_free");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(form.textContent).not.toContain("With the last 30 days");

  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "CF" } });
  fireEvent.click(within(form).getByRole("checkbox", { name: /On-call/ }));
  const threshold = within(form).getByRole("spinbutton", { name: "Threshold (%)" });
  fireEvent.change(threshold, { target: { value: "40" } });
  await act(async () => void fireEvent.click(within(form).getByRole("button", { name: "Create rule" })));
  expect(document.activeElement).toBe(threshold);
  expect(threshold.getAttribute("aria-invalid")).toBe("true");

  await act(async () => void fireEvent.click(within(form).getByRole("button", { name: "Cancel" })));
  expect(document.activeElement).toBe(button);
});
