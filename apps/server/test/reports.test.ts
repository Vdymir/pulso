import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { createReports, MAX_REPORTS_PER_APP, MAX_WIDGETS, resolveRange } from "../src/reports.ts";
import { DAY } from "../src/util.ts";

const ADMIN = "adm_test";
const PASSWORD = "correct horse battery";
// Noon UTC, so "today" holds data from the morning.
const NOW = Date.UTC(2026, 5, 15, 12);
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let appId: string;

type Res = { status: number; body: any; cookie: string | null };

const call = async (
  path: string,
  init: { method?: string; body?: unknown; bearer?: string; cookie?: string } = {},
): Promise<Res> => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-requested-with": "pulso" };
  if (init.cookie) headers.cookie = init.cookie;
  else headers.authorization = `Bearer ${init.bearer ?? ADMIN}`;
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  const cookie = res.headers.get("set-cookie");
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: cookie ? (cookie.split(";")[0] as string) : null };
};

const token = async (scopes: string[], appIds: string[] | null = null) =>
  (await call("/api/access/tokens", { method: "POST", body: { name: scopes.join("+"), scopes, appIds } })).body.secret as string;

const definition = (overrides: Record<string, unknown> = {}) => ({
  range: { type: "relative", days: 7 },
  filters: { platforms: [], appVersions: [] },
  widgets: [
    { id: "users", type: "kpi", metric: "active_users" },
    { id: "trend", type: "trend", metric: "sessions" },
  ],
  ...overrides,
});
const report = (overrides: Record<string, unknown> = {}) => ({
  name: "Weekly health",
  description: "",
  visibility: "shared",
  definition: definition(),
  ...overrides,
});
const reportsPath = () => `/api/apps/${appId}/reports`;

const session = (o: { id: string; user: string; at: number; platform?: string; version?: string; crashed?: boolean }) =>
  db
    .prepare(
      "INSERT INTO sessions (app_id, id, user_key, platform, app_version, started_at, last_seen, crashed) VALUES (?,?,?,?,?,?,?,?)",
    )
    .run(appId, o.id, o.user, o.platform ?? "ios", o.version ?? "1.0.0", o.at, o.at, o.crashed ? 1 : 0);
const event = (o: { id: string; name: string; user: string; at: number; platform?: string; kind?: string }) =>
  db
    .prepare(
      "INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, platform, app_version) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(o.id, appId, o.kind ?? "track", o.name, o.at, o.at, o.user, o.platform ?? "ios", "1.0.0");
const issue = (id: string, message: string) =>
  db
    .prepare("INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)")
    .run(id, appId, id, "TypeError", message, NOW, NOW);
const error = (o: { id: string; issue: string; at: number; fatal?: boolean; platform?: string; user?: string }) =>
  db
    .prepare(
      "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, user_key, platform, app_version) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(o.id, appId, o.issue, o.at, "TypeError", "boom", o.fatal ? 1 : 0, 0, o.user ?? "u1", o.platform ?? "ios", "1.0.0");

const audits = (action: string) =>
  db.prepare("SELECT target, details FROM audit_log WHERE action = ? ORDER BY seq").all(action) as {
    target: string | null;
    details: string | null;
  }[];

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid/", now: () => NOW });
  appId = (await call("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
});

describe("saved report definitions", () => {
  it("creates, reopens, edits, reorders and deletes a report, auditing every change", async () => {
    const created = await call(reportsPath(), { method: "POST", body: report() });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "Weekly health",
      visibility: "shared",
      revision: 1,
      mine: true,
      canEdit: true,
      canDelete: true,
      owner: { id: "owner" },
    });
    const id = created.body.id as string;

    const reopened = await call(`${reportsPath()}/${id}`);
    expect(reopened.body.definition).toEqual({ ...definition(), filters: { platforms: [], appVersions: [] } });

    // Reorder the widgets, add one and narrow the range: the whole definition is saved at once.
    const widgets = [
      { id: "trend", type: "trend", metric: "sessions" },
      { id: "users", type: "kpi", metric: "active_users" },
      { id: "top", type: "top_events", kind: "track", limit: 5, title: "Top events" },
    ];
    const saved = await call(`${reportsPath()}/${id}`, {
      method: "PUT",
      body: report({ name: "Health", revision: 1, definition: definition({ range: { type: "relative", days: 30 }, widgets }) }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.revision).toBe(2);
    expect(saved.body.definition.widgets.map((w: { id: string }) => w.id)).toEqual(["trend", "users", "top"]);

    // A tab that still holds revision 1 cannot overwrite the newer version.
    const stale = await call(`${reportsPath()}/${id}`, { method: "PUT", body: report({ revision: 1 }) });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("This report changed since you opened it");

    const list = await call(reportsPath());
    expect(list.body.reports.map((r: { name: string }) => r.name)).toEqual(["Health"]);

    expect((await call(`${reportsPath()}/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`${reportsPath()}/${id}`)).status).toBe(404);

    expect(audits("report.create")).toEqual([
      { target: id, details: JSON.stringify({ name: "Weekly health", visibility: "shared", widgets: 2 }) },
    ]);
    expect(audits("report.update")).toEqual([
      { target: id, details: JSON.stringify({ name: "Health", visibility: "shared", widgets: 3, revision: 2 }) },
    ]);
    expect(audits("report.delete")).toEqual([{ target: id, details: JSON.stringify({ name: "Health", visibility: "shared" }) }]);
  });

  it("rejects definitions that are not bounded", async () => {
    const post = (body: unknown) => call(reportsPath(), { method: "POST", body });
    const many = Array.from({ length: MAX_WIDGETS + 1 }, (_, i) => ({ id: `w${i}`, type: "kpi", metric: "sessions" }));
    expect((await post(report({ definition: definition({ widgets: many }) }))).status).toBe(400);
    const twins = [
      { id: "a", type: "kpi", metric: "sessions" },
      { id: "a", type: "kpi", metric: "events" },
    ];
    expect((await post(report({ definition: definition({ widgets: twins }) }))).body).toEqual({
      error: "Invalid report",
      detail: "Widget IDs must be unique",
    });
    const long = { type: "absolute", from: "2025-01-01", to: "2026-06-01" };
    expect((await post(report({ definition: definition({ range: long }) }))).status).toBe(400);
    const backwards = { type: "absolute", from: "2026-06-02", to: "2026-06-01" };
    expect((await post(report({ definition: definition({ range: backwards }) }))).status).toBe(400);
    expect((await post(report({ definition: definition({ range: { type: "relative", days: 400 } }) }))).status).toBe(400);
    const top = [{ id: "t", type: "top_events", limit: 500 }];
    expect((await post(report({ definition: definition({ widgets: top }) }))).status).toBe(400);
    const sql = [{ id: "x", type: "kpi", metric: "sessions; DROP TABLE reports" }];
    expect((await post(report({ definition: definition({ widgets: sql }) }))).status).toBe(400);
    expect((await post(report({ name: " " }))).status).toBe(400);
    expect((await call(reportsPath())).body.reports).toEqual([]);
  });

  it("caps the number of reports per app", async () => {
    for (let i = 0; i < MAX_REPORTS_PER_APP; i++)
      db.prepare(
        "INSERT INTO reports (id, app_id, name, visibility, owner_id, definition, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      ).run(`r${i}`, appId, `R${i}`, "private", "owner", JSON.stringify(definition()), NOW, NOW);
    const extra = await call(reportsPath(), { method: "POST", body: report() });
    expect(extra.status).toBe(409);
  });
});

describe("report permissions", () => {
  it("keeps private reports to their owner and shared reports to the app's readers", async () => {
    const editorA = await token(["read", "write"]);
    const editorB = await token(["read", "write"]);
    const reader = await token(["read"]);

    const mine = (await call(reportsPath(), { method: "POST", bearer: editorA, body: report({ visibility: "private" }) })).body;
    const shared = (await call(reportsPath(), { method: "POST", bearer: editorA, body: report({ name: "Team" }) })).body;

    // Someone else's private report does not exist for anyone else, not even the owner of the server.
    for (const bearer of [editorB, reader, ADMIN]) {
      expect((await call(`${reportsPath()}/${mine.id}`, { bearer })).status).toBe(404);
      expect((await call(`${reportsPath()}/${mine.id}/data`, { bearer })).status).toBe(404);
      expect((await call(reportsPath(), { bearer })).body.reports.map((r: { id: string }) => r.id)).toEqual([shared.id]);
    }
    expect((await call(reportsPath(), { bearer: editorA })).body.reports).toHaveLength(2);
    const put = (bearer: string, body: unknown) => call(`${reportsPath()}/${mine.id}`, { method: "PUT", bearer, body });
    expect((await put(editorB, report({ visibility: "private", revision: 1 }))).status).toBe(404);

    // Readers open and run shared reports but cannot save or delete them.
    const opened = await call(`${reportsPath()}/${shared.id}`, { bearer: reader });
    expect(opened.body).toMatchObject({ mine: false, canEdit: false, canDelete: false });
    expect((await call(`${reportsPath()}/${shared.id}/data`, { bearer: reader })).status).toBe(200);
    expect((await call(`${reportsPath()}/preview`, { method: "POST", bearer: reader, body: definition() })).status).toBe(200);
    expect((await call(reportsPath(), { method: "POST", bearer: reader, body: report() })).status).toBe(403);
    expect((await call(`${reportsPath()}/${shared.id}`, { method: "DELETE", bearer: reader })).status).toBe(403);

    // Other editors may edit a shared report, but only its owner decides who sees it.
    const edit = (bearer: string, body: unknown) => call(`${reportsPath()}/${shared.id}`, { method: "PUT", bearer, body });
    expect((await edit(editorB, report({ name: "Team", visibility: "private", revision: 1 }))).body).toEqual({
      error: "Only the owner can change who sees a report",
    });
    const edited = await edit(editorB, report({ name: "Team v2", revision: 1 }));
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ mine: false, canEdit: true, canDelete: false, owner: { id: shared.owner.id } });

    // Deleting a shared report takes its owner or someone who can manage the app.
    expect((await call(`${reportsPath()}/${shared.id}`, { method: "DELETE", bearer: editorB })).status).toBe(403);
    const manager = await token(["read", "write", "manage"]);
    expect((await call(`${reportsPath()}/${shared.id}`, { bearer: manager })).body.canDelete).toBe(true);
    expect((await call(`${reportsPath()}/${shared.id}`, { method: "DELETE", bearer: manager })).status).toBe(204);
    expect((await call(`${reportsPath()}/${mine.id}`, { method: "DELETE", bearer: editorA })).status).toBe(204);
  });

  it("scopes reports to the apps a principal can reach", async () => {
    const other = (await call("/api/apps", { method: "POST", body: { name: "Other" } })).body.id as string;
    const outsider = await token(["read", "write"], [other]);
    const created = (await call(reportsPath(), { method: "POST", body: report() })).body;
    expect((await call(reportsPath(), { bearer: outsider })).status).toBe(404);
    expect((await call(`${reportsPath()}/${created.id}`, { bearer: outsider })).status).toBe(404);
    expect((await call(reportsPath(), { method: "POST", bearer: outsider, body: report() })).status).toBe(404);
    // A report ID from another app is not found under this one.
    expect((await call(`/api/apps/${other}/reports/${created.id}`)).status).toBe(404);
  });

  it("drops a removed member's private reports and keeps their shared ones", async () => {
    const invited = await call("/api/access/members", {
      method: "POST",
      body: { email: "e@example.com", name: "E", role: "editor", appIds: null },
    });
    const { cookie } = await call("/api/auth/accept", {
      method: "POST",
      body: { token: invited.body.invite, password: PASSWORD },
    });
    const as = (body: unknown) => call(reportsPath(), { method: "POST", cookie: cookie as string, body });
    const priv = (await as(report({ visibility: "private" }))).body;
    const shared = (await as(report({ name: "Shared" }))).body;
    expect(priv.owner).toEqual({ id: invited.body.member.id, name: "e@example.com" });

    expect((await call(`/api/access/members/${invited.body.member.id}`, { method: "DELETE" })).status).toBe(204);
    expect(db.prepare("SELECT id FROM reports ORDER BY id").all()).toEqual([{ id: shared.id }]);
    expect(JSON.parse(audits("member.remove")[0]?.details ?? "{}")).toMatchObject({ privateReports: 1 });
  });
});

describe("running reports", () => {
  const seed = () => {
    const today = NOW - 2 * 3_600_000;
    const lastWeek = NOW - 8 * DAY;
    session({ id: "s1", user: "u1", at: today, platform: "ios" });
    session({ id: "s2", user: "u2", at: today + 1000, platform: "android", version: "2.0.0", crashed: true });
    session({ id: "s3", user: "u1", at: today - DAY, platform: "ios" });
    session({ id: "s4", user: "u3", at: lastWeek, platform: "ios" });
    event({ id: "e1", name: "purchase", user: "u1", at: today });
    event({ id: "e2", name: "purchase", user: "u2", at: today, platform: "android" });
    event({ id: "e3", name: "open", user: "u1", at: today - DAY });
    event({ id: "e4", name: "Home", user: "u1", at: today, kind: "screen" });
    issue("i1", "Cannot read id");
    issue("i2", "Timeout");
    error({ id: "x1", issue: "i1", at: today, fatal: true });
    error({ id: "x2", issue: "i1", at: today, platform: "android", user: "u2" });
    error({ id: "x3", issue: "i2", at: today });
    error({ id: "x4", issue: "i2", at: lastWeek - 30 * DAY });
  };

  const preview = (def: Record<string, unknown>) =>
    call(`${reportsPath()}/preview`, { method: "POST", body: definition(def) }).then((r) => {
      expect(r.status).toBe(200);
      return r.body as { range: { days: number }; widgets: any[]; truncated: boolean };
    });

  it("computes every widget kind for the saved range", async () => {
    seed();
    const result = await preview({
      widgets: [
        { id: "users", type: "kpi", metric: "active_users" },
        { id: "crash", type: "kpi", metric: "crash_free_sessions" },
        { id: "buy", type: "kpi", metric: "events", event: "purchase" },
        { id: "sessions", type: "trend", metric: "sessions" },
        { id: "rate", type: "trend", metric: "crash_free_sessions" },
        { id: "top", type: "top_events", kind: "track", limit: 1 },
        { id: "platforms", type: "breakdown", dimension: "platform", metric: "sessions" },
        { id: "issues", type: "top_issues", limit: 5 },
        { id: "fatal", type: "top_issues", fatalOnly: true },
      ],
    });
    expect(result.truncated).toBe(false);
    expect(result.range.days).toBe(7);
    const [users, crash, buy, sessions, rate, top, platforms, issues, fatal] = result.widgets;
    expect(users).toEqual({ id: "users", type: "kpi", value: 2, previous: 1 });
    expect(crash).toEqual({ id: "crash", type: "kpi", value: 0.6667, previous: 1 });
    expect(buy).toEqual({ id: "buy", type: "kpi", value: 2, previous: 0 });
    expect(sessions.points).toHaveLength(7);
    expect(sessions.points.slice(-2)).toEqual([
      { day: "2026-06-14", value: 1 },
      { day: "2026-06-15", value: 2 },
    ]);
    // Days without sessions have no crash-free rate rather than a perfect one.
    expect(rate.points[0]).toEqual({ day: "2026-06-09", value: null });
    expect(rate.points.at(-1)).toEqual({ day: "2026-06-15", value: 0.5 });
    expect(top.rows).toEqual([{ name: "purchase", count: 2, users: 2 }]);
    expect(platforms.rows).toEqual([
      { value: "ios", metric: 2 },
      { value: "android", metric: 1 },
    ]);
    expect(issues.rows).toEqual([
      { id: "i1", type: "TypeError", message: "Cannot read id", count: 2, fatal: 1, users: 2 },
      { id: "i2", type: "TypeError", message: "Timeout", count: 1, fatal: 0, users: 1 },
    ]);
    expect(fatal.rows.map((r: { id: string }) => r.id)).toEqual(["i1"]);
  });

  it("applies platform and version filters and absolute ranges", async () => {
    seed();
    const android = await preview({
      filters: { platforms: ["android"], appVersions: [] },
      widgets: [
        { id: "sessions", type: "kpi", metric: "sessions" },
        { id: "events", type: "kpi", metric: "events" },
        { id: "errors", type: "kpi", metric: "errors" },
      ],
    });
    expect(android.widgets.map((w) => w.value)).toEqual([1, 1, 1]);
    const versioned = await preview({
      filters: { platforms: [], appVersions: ["2.0.0"] },
      widgets: [{ id: "s", type: "kpi", metric: "sessions" }],
    });
    expect(versioned.widgets[0].value).toBe(1);
    const fixed = await preview({
      range: { type: "absolute", from: "2026-06-01", to: "2026-06-08" },
      widgets: [{ id: "s", type: "kpi", metric: "sessions" }],
    });
    expect(fixed.range.days).toBe(8);
    expect(fixed.widgets[0]).toMatchObject({ value: 1 });
  });

  it("runs a saved report and suggests filter values", async () => {
    seed();
    const created = (await call(reportsPath(), { method: "POST", body: report() })).body;
    const data = await call(`${reportsPath()}/${created.id}/data`);
    expect(data.body.widgets[0]).toEqual({ id: "users", type: "kpi", value: 2, previous: 1 });
    const options = await call(`${reportsPath()}/options`);
    expect(options.status).toBe(200);
    expect(options.body).toMatchObject({ platforms: ["ios", "android"], appVersions: ["2.0.0", "1.0.0"] });
    expect(options.body.events[0]).toBe("purchase");
    expect([...options.body.events].sort()).toEqual(["Home", "open", "purchase"]);
  });

  it("skips the widgets left when a run exceeds its time budget", () => {
    let t = 0;
    const reports = createReports(db, { now: () => NOW, budgetMs: 5, clock: () => (t += 4) });
    const run = reports.run(appId, {
      range: { type: "relative", days: 7 },
      filters: { platforms: [], appVersions: [] },
      widgets: [
        { id: "a", type: "kpi", metric: "sessions" },
        { id: "b", type: "kpi", metric: "events" },
        { id: "c", type: "trend", metric: "errors" },
      ],
    });
    expect(run.truncated).toBe(true);
    expect(run.widgets[0]).toMatchObject({ id: "a", value: 0 });
    expect(run.widgets[1]).toMatchObject({ id: "b", value: 0 });
    expect(run.widgets[2]).toEqual({ id: "c", type: "trend", skipped: true });
  });

  it("ends absolute ranges at the current time", () => {
    const r = resolveRange({ type: "absolute", from: "2026-06-10", to: "2026-06-30" }, NOW);
    expect(r).toEqual({ from: Date.UTC(2026, 5, 10), to: NOW, days: 21 });
  });
});
