// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { Permission, Principal, Probe, ProbesReport } from "../src/api.ts";
import { SecurityScreen } from "../src/Security.tsx";
import { AccessProvider } from "../src/session.tsx";

const AT = Date.UTC(2026, 11, 31, 23, 50);
const probe = (over: Partial<Probe> = {}): Probe => ({
  id: "p1",
  name: "Office",
  prefix: "prb_abcdefgh",
  destinations: ["ops"],
  createdAt: AT,
  createdBy: "owner",
  state: "reporting",
  lastReportAt: AT,
  everySeconds: 300,
  pausedUntil: null,
  clockOffsetMs: 1_000,
  outages: [],
  ...over,
});
let state: ProbesReport;
let requests: { method: string; path: string; body: unknown }[];
let fail: Response | null;
beforeEach(() => {
  state = { probes: [], destinations: [{ id: "ops", name: "Ops", type: "webhook" }] };
  requests = [];
  fail = null;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") return fail ?? Response.json(state);
    requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (fail) return fail;
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(method === "PUT" ? probe() : { probe: probe(), secret: "prb_shown-once" });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (permissions: Permission[] = ["admin"]) => {
  const principal: Principal = { kind: "owner", id: "o", name: "O", role: "owner", permissions, appIds: null };
  render(
    <AccessProvider principal={principal}>
      <SecurityScreen view="probes" sub={[]} />
    </AccessProvider>,
  );
};
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

it("explains what a probe is for when there are none, only to admins", async () => {
  show();
  expect(await screen.findByText(/No probes yet/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "External probes" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("heading", { name: "Outages seen from outside" })).toBeNull();
  cleanup();
  show(["read", "manage"]);
  expect(screen.getByRole("alert").textContent).toContain("Only admins");
});

it("says how each probe is, with words", async () => {
  state.probes = [
    probe({ pausedUntil: AT, clockOffsetMs: -3 * 3_600_000 }),
    probe({ id: "p2", name: "Home", state: "silent", destinations: [] }),
    probe({ id: "p3", name: "New", state: "waiting", lastReportAt: null, clockOffsetMs: null, destinations: ["gone"] }),
  ];
  show();
  const row = async (name: string) => (await screen.findByText(name)).closest("tr")!.textContent;
  expect(await row("Office")).toContain("Reporting");
  expect(await row("Office")).toContain("messages are paused until");
  expect(await row("Office")).toContain("Its clock is 3 h behind");
  expect(await row("Home")).toContain("Not reporting");
  expect(await row("Home")).toContain("Nobody");
  expect(await row("New")).toContain("Waiting for its first report");
  expect(await row("New")).toContain("Never");
  expect(screen.getByText("No probe has reported an outage.")).toBeTruthy();
});

it("shows the outages of every probe as what they say, the newest first", async () => {
  const outage = {
    id: "o1",
    kind: "down" as const,
    reason: "timeout",
    startedAt: AT,
    lastFailureAt: AT,
    upMs: 0,
    receivedAt: AT,
  };
  state.probes = [
    probe({ outages: [{ ...outage, endedAt: AT + 20 * 60_000 }] }),
    probe({
      id: "p2",
      name: "Home",
      outages: [{ ...outage, id: "o2", reason: "newer", endedAt: AT + 3_600_000, upMs: 600_000 }],
    }),
  ];
  show();
  const heading = await screen.findByRole("heading", { name: "Outages seen from outside" });
  const rows = within(heading.closest("section")!).getAllByRole("row").slice(1);
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringMatching(/^Home.*1 h, of which it answered 10 min.*newer$/),
    expect.stringMatching(/^Office.*20 min.*No answer in time$/),
  ]);
});

it("creates a probe and shows its credential once", async () => {
  show();
  await screen.findByText(/No probes yet/);
  await press("Add probe");
  const dialog = screen.getByRole("dialog", { name: "Add probe" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Office " } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Ops/ }));
  await act(async () => void fireEvent.submit(dialog.querySelector("form")!));
  expect(requests).toEqual([{ method: "POST", path: "/api/probes", body: { name: "Office", destinations: ["ops"] } }]);
  expect(document.activeElement?.textContent).toBe("Credential of “Office”");
  expect(screen.getByText("prb_shown-once")).toBeTruthy();
  await press("Done");
  expect(screen.queryByText("prb_shown-once")).toBeNull();
});

it("changes, replaces the credential of and deletes a probe, and keeps an error in its dialog", async () => {
  state.probes = [probe({ destinations: ["ops", "gone"] })];
  show();
  await screen.findByText("Office");
  await press("Edit Office");
  await act(async () => void fireEvent.submit(screen.getByRole("dialog").querySelector("form")!));
  await press("New credential for Office");
  await press("Replace");
  expect(screen.getByText("prb_shown-once")).toBeTruthy();
  await press("Done");
  await press("Delete Office");
  fail = Response.json({ error: "boom" }, { status: 500 });
  await press("Delete");
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("boom");
  fail = null;
  await press("Delete");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
    "PUT /api/probes/p1",
    "POST /api/probes/p1/credential",
    "DELETE /api/probes/p1",
    "DELETE /api/probes/p1",
  ]);
  expect(requests[0]!.body).toEqual({ name: "Office", destinations: ["ops"] });
});
