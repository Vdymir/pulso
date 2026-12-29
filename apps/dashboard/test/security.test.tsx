// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AuditEntry, Principal, SecurityCheck, SecurityReport } from "../src/api.ts";
import { App } from "../src/App.tsx";
import { adviceFor } from "../src/security/advice.ts";
import { describeEntry, SecurityScreen } from "../src/Security.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

const principal = (role: "admin" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: role === "admin" ? null : ["app_1"],
});
const admin = principal("admin", ["read", "write", "sourcemaps", "manage", "admin"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

type Call = { method: string; path: string; query: URLSearchParams };
const serve = (routes: Record<string, (call: Call) => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const parsed = new URL(String(url), "http://localhost");
    const call = { method: init.method ?? "GET", path: parsed.pathname, query: parsed.searchParams };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "unauthorized" }, { status: 401 });
  });
  return calls;
};

const renderScreen = (who: Principal, view?: string, sub: string[] = []) =>
  render(
    <AccessProvider principal={who}>
      <SecurityScreen view={view} sub={sub} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("shows the Security link and screen only to admins", async () => {
  serve({
    "GET /api/auth/me": () => Response.json(viewer),
    "GET /api/portfolio": () => Response.json({ apps: [], totals: {} }),
  });
  const { unmount } = render(<App />);
  await screen.findByRole("heading", { name: "Portfolio" });
  expect(screen.queryByRole("link", { name: "Security" })).toBeNull();
  unmount();

  serve({
    "GET /api/auth/me": () => Response.json(admin),
    "GET /api/portfolio": () => Response.json({ apps: [], totals: {} }),
  });
  render(<App />);
  expect((await screen.findByRole("link", { name: "Security" })).getAttribute("href")).toBe("#/security");
  cleanup();

  const calls = serve({});
  renderScreen(viewer);
  expect(screen.getByRole("alert").textContent).toContain("Only admins can see security.");
  expect(calls).toHaveLength(0);
});

const report: SecurityReport = {
  checkedAt: Date.UTC(2026, 11, 19, 10, 30),
  checks: [
    { id: "https", level: "risk", data: { publicUrl: "http://pulso.example.invalid" } },
    { id: "tokens_no_expiry", level: "warn", count: 2 },
    { id: "scrubbing_off", level: "warn", count: 1, apps: [{ id: "app_1", name: "Demo" }] },
    { id: "passkeys_missing", level: "info", count: 3 },
    { id: "team_accounts", level: "ok", count: 4 },
    { id: "admins", level: "ok", count: 1 },
  ],
};

it("explains each recommendation and collapses passing checks", async () => {
  const calls = serve({ "GET /api/security": () => Response.json(report) });
  renderScreen(admin);

  const risk = (await screen.findByRole("heading", { name: "Pulso is not served over HTTPS" })).closest("article")!;
  expect(within(risk).getByText("Risk")).toBeTruthy();
  expect(within(risk).getByText(/http:\/\/pulso\.example\.invalid/)).toBeTruthy();
  expect(
    within(risk)
      .getByRole("link", { name: /Deployment guide/ })
      .getAttribute("target"),
  ).toBe("_blank");
  expect(screen.getByRole("heading", { name: "2 API tokens never expire" })).toBeTruthy();
  const scrubbing = screen.getByRole("heading", { name: "Personal data scrubbing is off in 1 app" }).closest("article")!;
  expect(within(scrubbing).getByRole("link", { name: "Demo: Privacy" }).getAttribute("href")).toBe("#/apps/app_1/privacy");
  // A check from a newer server still renders, with generic words.
  const unknown = screen.getByRole("heading", { name: "Check “passkeys_missing”" }).closest("article")!;
  expect(within(unknown).getByText("Note")).toBeTruthy();
  expect(within(unknown).getByText(/does not describe yet/)).toBeTruthy();

  expect(screen.getByText("1 risk, 2 warnings and 1 note. 2 checks passed.")).toBeTruthy();
  const passing = screen.getByText("Passing checks (2)").closest("details")!;
  expect(passing.open).toBe(false);
  expect(within(passing).getByText("People sign in with their own accounts")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /admins/ })).toBeNull();

  expect(screen.getByRole("status").textContent).toContain("Checked at");
  await click(screen.getByRole("button", { name: "Check again" }));
  expect(calls.filter((c) => c.path === "/api/security")).toHaveLength(2);
});

it("explains why backups are missing, failing or old", async () => {
  const lastAt = Date.UTC(2026, 11, 18, 10, 0);
  const cases = [
    {
      level: "info",
      data: { state: "off", lastAt: null, error: null },
      title: "Pulso is not making backups",
      text: /PULSO_BACKUP_DIR/,
    },
    { level: "info", data: { state: "pending", lastAt: null, error: null }, title: /first backup/, text: /few minutes/ },
    {
      level: "warn",
      data: { state: "failed", lastAt: null, error: "disk full" },
      title: "The last backup failed",
      text: /disk full/,
    },
    {
      level: "warn",
      data: { state: "incomplete", lastAt, error: "2 OTA update files are missing" },
      title: "The last backup lacks files of OTA updates",
      text: "Fix this error: 2 OTA update files are missing",
    },
    {
      level: "warn",
      data: { state: "incomplete", lastAt, error: "The telemetry of the backends was not copied: locked" },
      title: /lacks the traces and logs/,
      text: /not copied: locked/,
    },
    { level: "warn", data: { state: "stale", lastAt, error: null }, title: /too old/, text: /last good backup is from .*2026/ },
  ] as const;
  for (const { level, data, title, text } of cases) {
    serve({ "GET /api/security": () => Response.json({ checkedAt: 0, checks: [{ id: "backups", level, data }] }) });
    renderScreen(admin);
    const card = (await screen.findByRole("heading", { name: title })).closest("article")!;
    expect(within(card).getByText(text)).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: /Backup guide/ })
        .getAttribute("href"),
    ).toEndWith("/docs/deploy/#backups");
    cleanup();
  }
});

const entry = (overrides: Partial<AuditEntry> & Pick<AuditEntry, "id" | "action">): AuditEntry => ({
  at: Date.now() - 60_000,
  appId: null,
  actor: { kind: "member", id: "m1", name: "ed@example.com", via: "session" },
  target: null,
  details: null,
  client: null,
  ...overrides,
});

const firstPage: AuditEntry[] = [
  entry({
    id: "e1",
    action: "flag.update",
    appId: "app_1",
    target: "new_checkout",
    details: { type: "boolean", enabled: true, rules: 0, rollout: null },
  }),
  entry({
    id: "e2",
    action: "member.invite",
    target: "m1",
    actor: { kind: "owner", id: "owner", name: "Owner", via: "bearer" },
    details: { email: "ed@example.com", role: "editor", appIds: null },
  }),
  entry({
    id: "e3",
    action: "auth.login_failed",
    actor: null,
    target: "x@example.com",
    details: { method: "password" },
    client: "203.0.113.9",
  }),
  entry({
    id: "e4",
    action: "access.denied",
    appId: "app_1",
    details: { method: "DELETE", route: "/api/apps/:appId/flags/:key", reason: "permission", needs: "write" },
  }),
  entry({ id: "e5", action: "backup.create", target: "nightly" }),
];

const rule = { kind: "new_issue", name: "Crashes", destinations: ["slack", "ops"], enabled: true };
const digest = { name: "Monday", frequency: "weekly", destinations: ["slack"], enabled: true };
it.each<[string, AuditEntry["details"], string]>([
  ["report.create", { name: "Launch", visibility: "app", widgets: 3 }, "Created report “Launch”"],
  ["report.delete", { name: "Launch", visibility: "app" }, "Deleted report “Launch”"],
  ["cohort.update", { name: "Payers", match: "all", activeDays: 30, conditions: [] }, "Changed cohort “Payers”"],
  ["experiment.update", { name: "Price", status: "running" }, "Changed experiment “Price”"],
  [
    "experiment.update",
    { name: "Price", status: "running", previousStatus: "draft" },
    "Changed experiment “Price”: from draft to running",
  ],
  ["survey.start", { name: "NPS", status: "active", previousStatus: "draft" }, "Started survey “NPS”"],
  ["survey.stop", { name: "NPS", status: "stopped", previousStatus: "active" }, "Stopped survey “NPS”"],
  ["ota.settings", { enabled: true, keyId: "main" }, "Turned OTA updates on"],
  [
    "ota.publish",
    { channel: "production", platforms: ["ios", "android"], rollback: false },
    "Published an OTA update for ios and android (production)",
  ],
  [
    "ota.publish",
    { channel: "production", platforms: ["ios"], rollback: false, percentage: 5 },
    "Published an OTA update for ios (production) to 5%",
  ],
  [
    "ota.rollout",
    { channel: "production", platform: "ios", status: "active", percentage: 25, previousPercentage: 5 },
    "Raised the OTA rollout for ios (production) to 25%",
  ],
  [
    "ota.rollout",
    { channel: "production", platform: "ios", status: "active", percentage: 25, previousPercentage: 25 },
    "Resumed the OTA rollout for ios (production) at 25%",
  ],
  [
    "ota.rollout",
    { channel: "production", platform: "ios", status: "paused", percentage: 25, previousPercentage: 25 },
    "Paused the OTA rollout for ios (production) at 25%",
  ],
  [
    "ota.rollout.auto_pause",
    { channel: "production", platform: "ios", percentage: 25, metric: "crashes", approvedBy: "Ana" },
    "Paused the OTA rollout for ios (production) at 25% by itself, as Ana approved",
  ],
  ["ota.policy.approve", { mode: "auto_pause", revision: 1 }, "Allowed automatic pauses in the channel t1"],
  ["ota.policy.revoke", { mode: "manual", revision: 2 }, "Revoked automatic pauses in the channel t1"],
  ["release.register", { commitSha: "8f464cc", artifacts: [] }, "Registered release “t1”"],
  [
    "deployment.register",
    { releaseId: "checkout-2.4.0", environment: "production", platforms: ["ios"] },
    "Registered deployment “t1” (checkout-2.4.0, production)",
  ],
  ["alert.create", rule, "Created alert rule “Crashes”: sent to slack and ops"],
  ["alert.update", { ...rule, enabled: false }, "Changed alert rule “Crashes”: paused, sent to slack and ops"],
  ["alert.delete", { kind: "new_issue", name: "Crashes" }, "Deleted alert rule “Crashes”"],
  ["alert.test", null, "Sent a test notification to t1"],
  [
    "alert.failed",
    { kind: "test", attempts: 1, error: "HTTP 404" },
    "Could not deliver a notification to t1 after 1 attempt: HTTP 404",
  ],
  ["digest.create", digest, "Created digest “Monday”: weekly, sent to slack"],
  ["digest.test", { name: "Monday", destinations: ["slack"] }, "Sent digest “Monday” now to slack"],
  // An entry without its details still names what it touched.
  ["digest.delete", null, "Deleted digest “t1”"],
])("says what %s did", (action, details, sentence) => {
  expect(describeEntry(entry({ action, target: "t1", details }), () => null)).toBe(sentence);
});

it("has a sentence for every action the server records", async () => {
  const server = new URL("../../server/src/", import.meta.url).pathname;
  const actions = new Set(["survey.start", "survey.stop"]); // routes/surveys.ts builds these two from a list
  for await (const file of new Bun.Glob("**/*.ts").scan(server))
    for (const [, action] of (await Bun.file(server + file).text()).matchAll(/\b(?:audit|action): "([a-z]+\.[a-z_]+)"/g))
      actions.add(action!);
  expect(actions.size).toBeGreaterThan(40);
  const raw = [...actions].filter((action) => describeEntry(entry({ action, target: "t1" }), () => null).includes(action));
  expect(raw).toEqual([]);
});

it("names Pulso as the author of a failed delivery", async () => {
  serve({
    "GET /api/apps": () => Response.json([app]),
    "GET /api/audit": () =>
      Response.json({
        entries: [
          entry({ id: "f1", action: "alert.failed", actor: null, target: "slack", details: { attempts: 5, error: "HTTP 500" } }),
        ],
        next: null,
      }),
  });
  renderScreen(admin, "activity");
  const item = within(await screen.findByRole("list", { name: "Activity" })).getByRole("listitem");
  expect(item.textContent).toContain("Could not deliver a notification to slack after 5 attempts: HTTP 500");
  expect(item.textContent).toContain("Pulso");
  expect(item.textContent).not.toContain("Unknown");
});

it("describes activity in plain sentences", async () => {
  serve({
    "GET /api/apps": () => Response.json([app]),
    "GET /api/audit": () => Response.json({ entries: firstPage, next: null }),
  });
  renderScreen(admin, "activity");
  const log = await screen.findByRole("list", { name: "Activity" });
  const items = within(log).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector(".audit-text")?.textContent)).toEqual([
    "Changed flag new_checkout in Demo: enabled",
    "Invited ed@example.com as editor for all apps",
    "Failed sign-in for x@example.com",
    "Denied DELETE /api/apps/:appId/flags/:key (needs write)",
    "backup.create: nightly",
  ]);
  expect(items[0]!.textContent).toContain("ed@example.com (member)");
  expect(items[0]!.textContent).toContain("Demo");
  expect(items[1]!.textContent).toContain("Owner (admin token, via API)");
  expect(items[2]!.textContent).toContain("Unknown");
  expect(items[2]!.textContent).toContain("from 203.0.113.9");
  expect(items[0]!.querySelector("time")?.textContent).toMatch(/^1\smin ago/);
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

it("filters by category and app, merging categories with several prefixes", async () => {
  const calls = serve({
    "GET /api/apps": () => Response.json([app]),
    "GET /api/audit": ({ query }) => {
      const action = query.get("action");
      if (action === "issue")
        return Response.json({
          entries: [entry({ id: "i1", action: "issue.update", at: 1000, target: "iss_1", details: { status: "resolved" } })],
          next: null,
        });
      if (action === "feedback")
        return Response.json({
          entries: [entry({ id: "f1", action: "feedback.update", at: 2000, target: "fb_1", details: { status: "planned" } })],
          next: null,
        });
      return Response.json({ entries: firstPage, next: null });
    },
  });
  renderScreen(admin, "activity");
  await screen.findByRole("list", { name: "Activity" });

  await act(async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "flags" } });
  });
  const audits = () => calls.filter((c) => c.path === "/api/audit");
  expect(audits().at(-1)!.query.get("action")).toBe("flag");

  await act(async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "App" }), { target: { value: "app_1" } });
  });
  expect(audits().at(-1)!.query.get("appId")).toBe("app_1");

  await act(async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "issues" } });
  });
  expect(
    audits()
      .slice(-2)
      .map((c) => c.query.get("action"))
      .sort(),
  ).toEqual(["feedback", "issue"]);
  const items = within(await screen.findByRole("list", { name: "Activity" })).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector(".audit-text")?.textContent)).toEqual([
    "Marked feedback fb_1 as planned",
    "Marked issue iss_1 as resolved",
  ]);
});

it("opens a category from the address and loads more entries on request", async () => {
  // A full page, as the server sends when there is more.
  const page = Array.from({ length: 50 }, (_, i) =>
    entry({ id: `new${i}`, action: "auth.login", at: Date.now() - i * 1000, details: { method: "password" } }),
  );
  const calls = serve({
    "GET /api/apps": () => Response.json([app]),
    "GET /api/audit": ({ query }) =>
      query.get("before") === "7"
        ? Response.json({ entries: [entry({ id: "old", action: "auth.logout", at: 1000 })], next: null })
        : Response.json({ entries: page, next: 7 }),
  });
  renderScreen(admin, "activity", ["auth"]);
  expect((screen.getByRole("combobox", { name: "Category" }) as HTMLSelectElement).value).toBe("auth");
  expect(await screen.findAllByText("Signed in")).toHaveLength(50);
  expect(calls.filter((c) => c.path === "/api/audit")).toHaveLength(1);
  expect(calls.find((c) => c.path === "/api/audit")!.query.get("action")).toBe("auth");

  await click(screen.getByRole("button", { name: "Load more" }));
  const last = calls.filter((c) => c.path === "/api/audit").at(-1)!;
  expect(last.query.get("before")).toBe("7");
  expect(last.query.get("action")).toBe("auth");
  const items = within(screen.getByRole("list", { name: "Activity" })).getAllByRole("listitem");
  expect(items).toHaveLength(51);
  expect(items[50]!.querySelector(".audit-text")?.textContent).toBe("Signed out");
  // The first new entry takes focus, since the button is gone.
  expect(document.activeElement).toBe(items[50]!);
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("1 more entry loaded");
});

it("has words for every check of the storage", () => {
  const cases: SecurityCheck[] = [
    { id: "disk_reserve", level: "risk", data: { apps: "full", telemetry: "full" } },
    { id: "disk_reserve", level: "warn", data: { apps: "ok", telemetry: "errors_only" } },
    { id: "disk_reserve", level: "warn", data: { apps: "ok", telemetry: "telemetry_off" } },
    { id: "disk_days", level: "warn", data: { days: 9 } },
    { id: "telemetry_file", level: "warn", data: { problem: "locked", moving: null, lostAt: null } },
    { id: "telemetry_file", level: "info", data: { problem: null, moving: 5000, lostAt: null } },
    { id: "telemetry_file", level: "warn", data: { problem: null, moving: null, lostAt: 0 } },
    { id: "erasures_pending", level: "warn", count: 1 },
  ];
  expect(cases.map((c) => adviceFor(c).title)).toEqual([
    "There is no space, so the apps have to wait",
    "Only the errors of the backend logs are stored, to save space",
    "Traces and logs of the backends are not stored, to save space",
    "The disk may run out of space in 9 days",
    "The file of the traces and logs cannot be used",
    "An update is moving the traces and logs",
    "The file of the traces and logs was missing, and a new one began",
    "1 erasure has not finished",
  ]);
  // One that passes has words too, and a problem from a newer server shows as it came.
  expect(adviceFor({ id: "disk_reserve", level: "ok", data: { apps: "ok", telemetry: "ok" } }).passed).toBe(
    "The disk has room for everything",
  );
  expect(adviceFor({ id: "telemetry_file", level: "warn", data: { problem: "newer" } }).fix).toBe("newer");
});
