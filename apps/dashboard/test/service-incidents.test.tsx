// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, setSystemTime, vi } from "bun:test";
import type {
  AppInfo,
  MaintenanceWindow,
  Permission,
  Principal,
  ServiceIncident,
  ServiceIncidentDetail,
  ServiceIncidents,
} from "../src/api.ts";
import { describeEntry } from "../src/security/describe-entry.ts";
import { AccessProvider } from "../src/session.tsx";
import { ServicesTab } from "../src/tabs/Services.tsx";

// A few minutes before midnight UTC, which is another day in most places.
const NOW = Date.UTC(2026, 11, 28, 23, 50);
const MINUTE = 60_000;
const incident = (next: Partial<ServiceIncident> = {}): ServiceIncident => ({
  id: "i1",
  state: "down",
  monitorId: "m1",
  serviceId: "s1",
  monitor: "Health",
  service: "checkout-api",
  environment: "production",
  startedAt: NOW - 65 * MINUTE,
  startedExact: true,
  detectedAt: NOW - 63 * MINUTE,
  lastOkAt: NOW - 66 * MINUTE,
  lastFailureAt: NOW,
  endedAt: null,
  endReason: null,
  downMs: 65 * MINUTE,
  upMs: 0,
  unobservedMs: 0,
  reopened: 0,
  failures: 66,
  reasons: { timeout: 6, status: 60 },
  first: { reason: "status", status: 503 },
  last: { reason: "timeout", status: null },
  inMaintenance: false,
  acknowledged: null,
  ...next,
});
const window = (next: Partial<MaintenanceWindow> = {}): MaintenanceWindow => ({
  id: "w1",
  state: "planned",
  monitor: null,
  service: { id: "s1", name: "checkout-api", environment: "production" },
  startsAt: NOW + 20 * MINUTE,
  endsAt: NOW + 80 * MINUTE,
  note: "New database",
  createdBy: "Ana",
  revision: 3,
  ...next,
});

const BASE = "/api/apps/app";
let list: ServiceIncidents;
let detail: ServiceIncidentDetail;
let windows: MaintenanceWindow[];
let sent: { method: string; path: string; body: any }[];
let answers: Record<string, () => Response>;
beforeEach(() => {
  setSystemTime(NOW);
  list = { open: 1, incidents: [incident()], next: null };
  detail = { incident: incident(), timeline: [], maintenance: [], notices: [] };
  windows = [];
  sent = [];
  answers = {};
  const services = [{ id: "s1", name: "checkout-api", environment: "production", monitors: [] }];
  const limits = { services: 50, monitors: 50, minIntervalSeconds: 60, maxTimeoutMs: 30_000 };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = String(input);
    if (method !== "GET") sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const special = answers[`${method} ${path}`] ?? answers[`${method} ${path.split("?")[0]}`];
    if (special) return special();
    // Its own tests are in incident-impact.test.tsx.
    if (path.endsWith("/impact")) return new Promise<Response>(() => {});
    if (path.startsWith(`${BASE}/service-incidents/`)) return Response.json(detail);
    if (path.startsWith(`${BASE}/service-incidents`)) return Response.json(list);
    if (path.startsWith(`${BASE}/maintenance`))
      return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ windows });
    return Response.json({ monitoring: { enabled: true, limits }, services });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSystemTime();
});

const show = (sub: string[] = [], permissions: Permission[] = ["read", "write", "manage"]) => {
  const principal: Principal = { kind: "member", id: "x", name: "X", role: "admin", permissions, appIds: null };
  render(
    <AccessProvider principal={principal}>
      <ServicesTab app={{ id: "app", name: "Shop" } as AppInfo} sub={sub} />
    </AccessProvider>,
  );
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

it("lists the incidents, and the older ones when asked", async () => {
  list = {
    open: 1,
    incidents: [
      incident({ acknowledged: { at: NOW, by: "Ana" } }),
      incident({ id: "i2", state: "unknown", monitor: "Login", startedExact: false }),
    ],
    next: "cursor/1",
  };
  const old = incident({
    id: "i3",
    monitor: "Search",
    state: "ended",
    endReason: "recovered",
    endedAt: NOW,
    inMaintenance: true,
  });
  const paused = incident({ id: "i4", monitor: "Files", state: "ended", endReason: "paused", endedAt: NOW });
  answers[`GET ${BASE}/service-incidents?state=ended&limit=20&before=cursor%2F1`] = () =>
    Response.json({ open: 1, incidents: [old, paused, incident()], next: null });
  show();
  const region = await screen.findByRole("region", { name: "Incidents" });
  const row = async (name: RegExp) => (await within(region).findByText(name)).closest("tr")!;
  expect((await row(/Health/)).textContent).toContain("DownAcknowledged by Ana");
  expect((await row(/Health/)).textContent).toContain("1 h 5 min");
  expect((await row(/Health/)).textContent).toContain("Unexpected status × 60, No answer in time × 6");
  expect((await row(/Login/)).textContent).toContain("Unknown");
  expect((await row(/Login/)).textContent).toContain("or before");
  expect(
    within(await row(/Health/))
      .getByRole("link")
      .getAttribute("href"),
  ).toBe("#/apps/app/services/incidents/i1");
  fireEvent.click(button("Show older"));
  expect((await row(/Search/)).textContent).toContain("RecoveredBegan in maintenance");
  expect((await row(/Files/)).textContent).toContain("Ended");
  expect(within(region).getAllByText(/Health/)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
});

it("explains an empty list and a failed load", async () => {
  list = { open: 0, incidents: [], next: null };
  show([], ["read"]);
  expect(await screen.findByText(/^No incidents\./)).toBeTruthy();
  expect(await screen.findByText(/^Nothing planned\./)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New maintenance" })).toBeNull();
  cleanup();
  answers[`GET ${BASE}/service-incidents`] = () => Response.json({ error: "boom" }, { status: 500 });
  show();
  expect((await screen.findByRole("alert")).textContent).toContain("boom");
  delete answers[`GET ${BASE}/service-incidents`];
  fireEvent.click(button("Retry"));
  expect(await screen.findByText(/^No incidents\./)).toBeTruthy();
});

it("tells one incident with its evidence, and hostile text as text", async () => {
  const hostile = "<img src=x onerror=alert(1)>";
  detail = {
    incident: incident({
      state: "ended",
      endReason: "recovered",
      endedAt: NOW,
      unobservedMs: 10 * MINUTE,
      acknowledged: { at: NOW - MINUTE, by: hostile },
    }),
    timeline: [
      { id: 1, at: NOW - 30 * MINUTE, kind: "unobserved", by: null, from: NOW - 40 * MINUTE },
      { id: 2, at: NOW - 20 * MINUTE, kind: "note", by: "Ana", text: hostile },
      { id: 3, at: NOW, kind: "from_a_newer_server", by: null },
    ],
    maintenance: [window({ state: "ended" })],
    notices: [{ ruleId: "r", destination: "team", stage: "recovered", at: NOW, reminders: 0, down: "sent" }],
  };
  show(["incidents", "i1"], ["read"]);
  expect(await screen.findByRole("heading", { name: "Incident of checkout-api" })).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
  const text = document.body.textContent!;
  expect(text).toContain("Not observed10 min");
  expect(text).toContain("Pulso was not looking for 10 min");
  expect(text).toContain("Unexpected status (503) / No answer in time");
  expect(text).toContain("2026-12-29 00:10 UTC to 2026-12-29 01:10 UTC: New database");
  expect(text).toContain("team: Told that it recovered");
  expect(text).toContain("from_a_newer_server");
  // Readers change nothing, and nobody acknowledges what ended.
  expect(screen.queryAllByRole("button")).toEqual([]);
});

it("acknowledges, writes a note and says why something was refused", async () => {
  show(["incidents", "i1"]);
  fireEvent.click(await screen.findByRole("button", { name: "Acknowledge" }));
  await screen.findByText("Acknowledged.");
  expect(sent[0]).toMatchObject({ method: "PUT", path: `${BASE}/service-incidents/i1/acknowledgement` });
  answers[`POST ${BASE}/service-incidents/i1/notes`] = () =>
    Response.json({ error: "An incident can have at most 20 notes" }, { status: 409 });
  const field = screen.getByLabelText(/^Add a note/) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: " The disk was full " } });
  fireEvent.click(button("Add note"));
  expect((await screen.findByRole("alert")).textContent).toContain("at most 20 notes");
  // What was written is not lost.
  expect(field.value).toBe(" The disk was full ");
  delete answers[`POST ${BASE}/service-incidents/i1/notes`];
  detail.timeline = [{ id: 7, at: NOW, kind: "note", by: "X", text: "The disk was full" }];
  fireEvent.click(button("Add note"));
  await screen.findByText("Note added.");
  expect(sent.at(-1)!.body).toEqual({ text: "The disk was full" });
  expect(field.value).toBe("");
  fireEvent.click(button("Delete the note “The disk was full”"));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: `${BASE}/service-incidents/i1/notes/7` }));
});

it("plans maintenance in UTC, across midnight, and changes it with the revision that was read", async () => {
  windows = [window(), window({ id: "w2", state: "active", startsAt: NOW - 90_000, note: null })];
  show();
  const region = await screen.findByRole("region", { name: "Maintenance" });
  await within(region).findByText("New database");
  expect(region.textContent).toContain("2026-12-29 00:10 UTC2026-12-29 01:10 UTC");
  fireEvent.click(button("New maintenance"));
  let form = screen.getByRole("form", { name: "New maintenance" });
  expect(form.textContent).toContain("Now it is 2026-12-28 23:50 UTC");
  fireEvent.change(within(form).getByLabelText(/^End/), { target: { value: "2026-12-29T02:00" } });
  fireEvent.click(button("Save maintenance"));
  await screen.findByText("Saved.");
  expect(sent[0]!.body).toEqual({ serviceId: "s1", startsAt: null, endsAt: Date.UTC(2026, 11, 29, 2), note: null });

  fireEvent.click(screen.getAllByRole("button", { name: /^Edit the maintenance/ })[1]!);
  form = screen.getByRole("form", { name: /^Maintenance of/ });
  // It already began.
  expect(within(form).queryByLabelText(/^Start/)).toBeNull();
  fireEvent.change(within(form).getByLabelText(/^End/), { target: { value: "2026-12-29T03:00" } });
  answers[`PUT ${BASE}/maintenance/w2`] = () =>
    Response.json({ error: "Someone changed that maintenance meanwhile" }, { status: 409 });
  fireEvent.click(button("Save maintenance"));
  expect((await within(form).findByRole("alert")).textContent).toContain("Open it again");
  expect(sent.at(-1)!.body).toEqual({ startsAt: NOW - 90_000, endsAt: Date.UTC(2026, 11, 29, 3), note: null, revision: 3 });
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  fireEvent.click(button(/^Cancel the maintenance/));
  await screen.findByText("Maintenance cancelled.");
  expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: `${BASE}/maintenance/w1` });
});

it("tells it in the activity log", () => {
  const details = { name: "Health", service: "checkout-api", startsAt: NOW, endsAt: NOW + 30 * MINUTE };
  const entry = (action: string) =>
    describeEntry({ id: "1", at: 1, appId: "app", actor: null, action, target: "i1", details, client: null }, () => null);
  expect(["service_incident.acknowledge", "service_incident.note", "maintenance.create", "maintenance.end"].map(entry)).toEqual([
    "Acknowledged the incident of “Health” in checkout-api",
    "Wrote a note in the incident of “Health” in checkout-api",
    "Planned maintenance of “Health” from 2026-12-28 23:50 UTC to 2026-12-29 00:20 UTC",
    "Ended or cancelled the maintenance of “Health”",
  ]);
});
