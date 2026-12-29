// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { AppInfo, Monitor, Permission, Principal, ServicesState } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { ServicesTab } from "../src/tabs/Services.tsx";
import { describeEntry } from "../src/security/describe-entry.ts";

const monitor = (next: Partial<Monitor> = {}): Monitor => ({
  id: "m1",
  name: "Health",
  url: "https://api.example.invalid/health",
  method: "GET",
  intervalSeconds: 300,
  timeoutMs: 10_000,
  expectedStatus: ["200-299"],
  expectedText: null,
  maxRedirects: 0,
  failAfter: 3,
  recoverAfter: 2,
  paused: false,
  state: "up",
  unknownReason: null,
  since: Date.now(),
  successes: 4,
  failures: 0,
  checkedAt: Date.now(),
  nextCheckAt: Date.now(),
  lastResult: { at: Date.now(), outcome: "ok", reason: null, status: 200, durationMs: 84 },
  ...next,
});
const failed = (reason: string, status: number | null = null) => ({
  at: Date.now(),
  outcome: "failed" as const,
  reason,
  status,
  durationMs: null,
});

let state: ServicesState;
let sent: { method: string; path: string; body: any }[];
let answers: Record<string, () => Response>;
beforeEach(() => {
  state = {
    monitoring: { enabled: true, limits: { services: 50, monitors: 50, minIntervalSeconds: 60, maxTimeoutMs: 30_000 } },
    services: [{ id: "s1", name: "checkout-api", environment: "production", monitors: [monitor()] }],
  };
  sent = [];
  answers = {
    "GET /api/apps/app/service-incidents": () => Response.json({ open: 0, incidents: [], next: null }),
    "GET /api/apps/app/maintenance": () => Response.json({ windows: [] }),
  };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = String(input);
    if (method !== "GET") sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const special = answers[`${method} ${path.split("?")[0]}`];
    if (special) return special();
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(state);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (permissions: Permission[] = ["read", "manage"]) => {
  const principal: Principal = { kind: "member", id: "x", name: "X", role: "admin", permissions, appIds: null };
  render(
    <AccessProvider principal={principal}>
      <ServicesTab app={{ id: "app", name: "Shop" } as AppInfo} />
    </AccessProvider>,
  );
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

it("shows each state with a word, and why it is unknown", async () => {
  state.services[0]!.monitors = [
    monitor(),
    monitor({ id: "m2", name: "Login", state: "down", lastResult: failed("status", 503) }),
    monitor({ id: "m3", name: "Search", state: "unknown", unknownReason: "stale", lastResult: failed("timeout") }),
    monitor({ id: "m4", name: "Files", state: "unknown", unknownReason: "never_checked", lastResult: null }),
    monitor({ id: "m5", name: "Old", state: "paused", paused: true }),
    monitor({ id: "m6", name: "New", state: "unknown", unknownReason: "from_a_newer_server", lastResult: failed("newer") }),
  ];
  show();
  const region = await screen.findByRole("region", { name: "checkout-api, production" });
  const row = (name: string) => within(region).getByText(name).closest("tr")!.textContent;
  expect(row("Health")).toContain("Up");
  expect(row("Health")).toContain("OK (200)84 ms");
  expect(row("Health")).toContain("every 5 min");
  expect(row("Login")).toContain("DownUnexpected status (503)");
  expect(row("Search")).toContain("UnknownNo recent results");
  expect(row("Files")).toContain("Not checked yet—");
  expect(row("Old")).toContain("Paused");
  expect(row("New")).toContain("from_a_newer_server");
  // The URL is text: Pulso does not invite anybody to open it. The only links go to the traces and the logs of the service.
  const links = within(region).queryAllByRole("link");
  expect(links.map((link) => link.getAttribute("href")!.split("/").slice(0, 5))).toEqual([
    ["#", "apps", "app", "services", "traces"],
    ["#", "apps", "app", "services", "logs"],
  ]);
});

it("explains an empty page, a server with monitoring off and a failed load", async () => {
  state.services = [];
  state.monitoring.enabled = false;
  show();
  expect(await screen.findByText(/No services yet\. Add the backend/)).toBeTruthy();
  expect(screen.getByText(/turned monitoring off/)).toBeTruthy();
  cleanup();
  show(["read"]);
  expect(await screen.findByText("No services yet. An admin can add them.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New service" })).toBeNull();
  cleanup();
  answers["GET /api/apps/app/services"] = () => Response.json({ error: "boom" }, { status: 500 });
  show();
  expect((await screen.findByRole("alert")).textContent).toContain("boom");
  delete answers["GET /api/apps/app/services"];
  fireEvent.click(button("Retry"));
  expect(await screen.findByText(/No services yet/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says that what is on screen may be old when it cannot load it again", async () => {
  show();
  await screen.findByText("Health");
  answers["GET /api/apps/app/services"] = () => Response.json({ error: "boom" }, { status: 500 });
  answers["POST /api/apps/app/monitors/m1/check"] = () =>
    Response.json({ error: "It was checked a moment ago" }, { status: 429 });
  fireEvent.click(button("Check Health now"));
  await waitFor(() => expect(screen.getAllByRole("alert").map((x) => x.textContent)).toHaveLength(2));
  const [first, second] = screen.getAllByRole("alert");
  expect(first!.textContent).toBe("It was checked a moment ago");
  expect(second!.textContent).toContain("What you see may be out of date.");
  expect(screen.getByText("Health")).toBeTruthy();
});

it("lets readers see results and nothing else", async () => {
  answers["GET /api/apps/app/monitors/m1"] = () =>
    Response.json({ service: {}, monitor: monitor(), results: [failed("tls"), monitor().lastResult] });
  show(["read", "write"]);
  fireEvent.click(await screen.findByRole("button", { name: "Results of Health" }));
  expect(await screen.findByText("TLS or certificate error")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Edit|Delete|Check|Add/ })).toBeNull();
});

it("adds a service, and a monitor with what was written", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "New service" }));
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: " search " } });
  fireEvent.click(button("Save service"));
  await screen.findByText("Saved.");
  expect(sent[0]).toEqual({
    method: "POST",
    path: "/api/apps/app/services",
    body: { name: "search", environment: "production" },
  });

  fireEvent.click(button("Add a monitor to checkout-api"));
  const form = screen.getByRole("form", { name: "New monitor of checkout-api" });
  const field = (name: RegExp) => within(form).getByLabelText(name);
  fireEvent.change(field(/^Name/), { target: { value: "API" } });
  fireEvent.change(field(/^URL/), { target: { value: "https://api.example.invalid/v2" } });
  fireEvent.change(field(/^Expected status/), { target: { value: "200-299, 401" } });
  fireEvent.change(field(/^Timeout/), { target: { value: "5" } });
  fireEvent.change(field(/^Check/), { target: { value: "600" } });
  answers["POST /api/apps/app/services/s1/monitors"] = () =>
    Response.json({ error: "Pulso cannot monitor that address" }, { status: 400 });
  fireEvent.click(button("Save monitor"));
  expect((await within(form).findByRole("alert")).textContent).toContain("Whoever runs the server can allow it");
  delete answers["POST /api/apps/app/services/s1/monitors"];
  fireEvent.click(button("Save monitor"));
  await screen.findByText("Saved.");
  expect(sent.at(-1)!.body).toEqual({
    name: "API",
    url: "https://api.example.invalid/v2",
    method: "GET",
    intervalSeconds: 600,
    timeoutMs: 5_000,
    expectedStatus: ["200-299", "401"],
    expectedText: null,
    maxRedirects: 0,
    failAfter: 3,
    recoverAfter: 2,
    paused: false,
  });
});

it("changes only the settings of a monitor, and asks before deleting", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Health" }));
  fireEvent.click(screen.getByLabelText("Paused"));
  fireEvent.click(button("Save monitor"));
  await screen.findByText("Saved.");
  expect(sent[0]).toMatchObject({
    method: "PUT",
    path: "/api/apps/app/monitors/m1",
    body: { paused: true, intervalSeconds: 300 },
  });
  // The server refuses fields that it does not know, such as the state.
  expect(Object.keys(sent[0]!.body)).toHaveLength(11);

  fireEvent.click(button("Delete service checkout-api"));
  const dialog = screen.getByRole("dialog", { name: "Delete “checkout-api”?" });
  expect(dialog.textContent).toContain("Its monitors and their results are deleted too");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "/api/apps/app/services/s1" });
});

it("tells changes and checks in the activity log", () => {
  const entry = (action: string) =>
    describeEntry(
      { id: "1", at: 1, appId: "app", actor: null, action, target: "m1", details: { name: "Health" }, client: null },
      () => null,
    );
  expect(["service.create", "monitor.update", "monitor.delete", "monitor.check"].map(entry)).toEqual([
    "Created service “Health”",
    "Changed monitor “Health”",
    "Deleted monitor “Health”",
    "Checked monitor “Health”",
  ]);
});
