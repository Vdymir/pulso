import { Effect } from "effect";
import { beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- restarts and migrations need a database file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- restarts and migrations need a database file.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe as describeNotification, parseDestinations, signature, TEST_LIMIT } from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import {
  canonicalTimeZone,
  isoDate,
  lastOccurrence,
  localDay,
  localInstant,
  nextOccurrence,
  periodBefore,
  type Schedule,
} from "../src/digests.ts";
import { DAY, nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const SECRET = "whsec_0123456789abcdef";
const HOUR = 3_600_000;
const destinations = parseDestinations(
  JSON.stringify([
    { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso", secret: SECRET },
    { id: "slack", name: "Slack", type: "slack", url: "https://hooks.slack.com/services/T000/B000/secret-path", locale: "es" },
    { id: "discord", name: "Discord", type: "discord", url: "https://discord.com/api/webhooks/1/x" },
    {
      id: "mail",
      name: "Mail",
      type: "email",
      endpoint: "https://mail.example.invalid/emails",
      apiKey: "re_secret_key",
      from: "Pulso <alerts@example.invalid>",
      to: ["team@example.invalid"],
    },
  ]),
);

let sent: { url: string; headers: Headers; body: string }[];
let clock: number;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let appId: string;

const start = (database: ReturnType<typeof openDb>) =>
  createApp(database, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => clock,
    alertDestinations: destinations,
    alertFetch: async (input, init) => {
      const request = new Request(String(input), init);
      sent.push({ url: request.url, headers: request.headers, body: await request.text() });
      return new Response(null, { status: 200 });
    },
  });

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};
const dispatch = () => Effect.runPromise(app.alerts.dispatch(100));

const utc = (iso: string) => Date.parse(iso);
const daily = (timeZone: string, hour = 9): Schedule => ({ frequency: "daily", weekday: null, hour, timeZone });
const digest = (body: Record<string, unknown> = {}) =>
  api(`/api/apps/${appId}/digests`, {
    method: "POST",
    body: { name: "Team", destinations: ["hook"], frequency: "daily", hour: 9, ...body },
  });
const rows = () =>
  db.prepare("SELECT * FROM alert_deliveries ORDER BY created_at, rowid").all() as {
    app_id: string;
    digest_id: string | null;
    destination: string;
    kind: string;
    status: string;
    dedup_key: string;
    payload: string;
  }[];
const facts = (row = 0) => JSON.parse(rows()[row]?.payload ?? "{}").facts;

// ───────── Data ─────────

const session = (ts: number, user: string, crashed = false) =>
  db
    .prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen, crashed) VALUES (?, ?, ?, ?, ?, ?)")
    .run(appId, shortId(), user, ts, ts, crashed ? 1 : 0);
const event = (ts: number, name: string, user = "ana@example.com", kind = "track") =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(shortId(), appId, kind, name, ts, ts, user);
const issue = (ts: number, type: string, message: string, users: (string | null)[]) => {
  const id = shortId();
  db.prepare(
    "INSERT INTO issues (id, app_id, fingerprint, type, message, culprit, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 'secretFile', ?, ?)",
  ).run(id, appId, id, type, message, ts, ts);
  for (const user of users)
    db.prepare(
      "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, user_key) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)",
    ).run(shortId(), appId, id, ts, type, message, user);
};
const purchase = (ts: number, price: number, environment = "PRODUCTION") =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, price_usd, ts, environment, raw, received_at) VALUES (?, ?, 'RENEWAL', ?, ?, ?, '{}', ?)",
    )
    .run(shortId(), appId, price, ts, environment, ts);
const createdAt = (ts: number) => db.prepare("UPDATE apps SET created_at = ? WHERE id = ?").run(ts, appId);

const setup = async (database = openDb(":memory:")) => {
  db = database;
  app = start(db);
  appId = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
};

beforeEach(async () => {
  sent = [];
  clock = utc("2026-06-10T12:00:00Z");
  await setup();
});

// ───────── Calendar ─────────

describe("time zones", () => {
  it("validates and canonicalises IANA names", () => {
    expect(canonicalTimeZone("europe/madrid")).toBe("Europe/Madrid");
    expect(canonicalTimeZone("utc")).toBe("UTC");
    for (const bad of ["Mars/Olympus", "+02:00", "-0500", ""]) expect(canonicalTimeZone(bad)).toBeNull();
  });

  it("moves an hour that does not exist forward and takes the first of a repeated one", () => {
    const at = (zone: string, day: string, hour: number) => localInstant(zone, utc(day) / DAY, hour);
    expect(at("America/New_York", "2026-03-08", 2)).toBe(utc("2026-03-08T07:00:00Z"));
    expect(at("America/New_York", "2026-11-01", 1)).toBe(utc("2026-11-01T05:00:00Z"));
    expect(at("Europe/Madrid", "2026-03-29", 2)).toBe(utc("2026-03-29T01:00:00Z"));
    expect(at("Europe/Madrid", "2026-10-25", 2)).toBe(utc("2026-10-25T00:00:00Z"));
    expect(at("Asia/Kolkata", "2026-01-02", 0)).toBe(utc("2026-01-01T18:30:00Z"));
    expect(at("Australia/Lord_Howe", "2026-10-04", 2)).toBe(utc("2026-10-03T15:30:00Z"));
  });

  it("covers whole local days, 23 or 25 hours long across a clock change", () => {
    const lengthOf = (zone: string, day: string) => {
      const { current } = periodBefore(daily(zone), utc(day) / DAY + 1);
      return (current.to + 1 - current.from) / HOUR;
    };
    expect(lengthOf("America/New_York", "2026-03-08")).toBe(23);
    expect(lengthOf("America/New_York", "2026-11-01")).toBe(25);
    expect(lengthOf("Europe/Madrid", "2026-03-29")).toBe(23);
    expect(lengthOf("Europe/Madrid", "2026-10-25")).toBe(25);
    expect(lengthOf("Asia/Kolkata", "2026-05-01")).toBe(24);
    const week = periodBefore({ ...daily("Asia/Kolkata"), frequency: "weekly", weekday: 1 }, utc("2026-06-08") / DAY);
    expect([isoDate(week.current.first), isoDate(week.current.last)]).toEqual(["2026-06-01", "2026-06-07"]);
    expect([isoDate(week.previous.first), isoDate(week.previous.last)]).toEqual(["2026-05-25", "2026-05-31"]);
    expect(week.current.from).toBe(utc("2026-05-31T18:30:00Z"));
  });

  it("finds the next and last due times of daily and weekly schedules", () => {
    const now = utc("2026-06-10T12:00:00Z"); // a Wednesday
    expect(nextOccurrence(daily("UTC"), now).at).toBe(utc("2026-06-11T09:00:00Z"));
    expect(lastOccurrence(daily("UTC"), now).at).toBe(utc("2026-06-10T09:00:00Z"));
    expect(nextOccurrence(daily("UTC"), utc("2026-06-10T09:00:00Z")).at).toBe(utc("2026-06-11T09:00:00Z"));
    const monday: Schedule = { frequency: "weekly", weekday: 1, hour: 8, timeZone: "Europe/Madrid" };
    expect(nextOccurrence(monday, now).at).toBe(utc("2026-06-15T06:00:00Z"));
    expect(lastOccurrence(monday, now).at).toBe(utc("2026-06-08T06:00:00Z"));
    expect(isoDate(localDay("Pacific/Kiritimati", now))).toBe("2026-06-11");
  });

  it.each([
    ["America/New_York", 2, "2026-03-06T12:00:00Z"],
    ["America/New_York", 1, "2026-10-30T12:00:00Z"],
    ["Europe/Madrid", 2, "2026-03-27T12:00:00Z"],
    ["Europe/Madrid", 2, "2026-10-23T12:00:00Z"],
    ["Asia/Kolkata", 9, "2026-05-30T12:00:00Z"],
  ])("sends exactly one digest a day in %s at %i:00 from %s", async (timeZone, hour, from) => {
    clock = utc(from);
    await digest({ timeZone, hour });
    for (const end = clock + 4 * DAY; clock <= end; clock += HOUR / 4) app.digests.tick();
    const periods = rows().map((_, i) => facts(i).to);
    expect(periods).toEqual([...new Set(periods)]);
    expect(periods).toHaveLength(4);
    // Consecutive days: none skipped on the day the clocks change.
    expect(periods.map((p) => utc(p) / DAY - utc(periods[0]) / DAY)).toEqual([0, 1, 2, 3]);
  });
});

// ───────── Configuration ─────────

describe("digest routes", () => {
  it("creates, lists, updates and deletes, with audit entries", async () => {
    const created = await digest({ timeZone: "asia/kolkata" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ timeZone: "Asia/Kolkata", enabled: true, frequency: "daily", hour: 9 });
    expect(created.body.nextRunAt).toBe(utc("2026-06-11T03:30:00Z"));
    const id = created.body.id;
    const updated = await api(`/api/apps/${appId}/digests/${id}`, {
      method: "PUT",
      body: { name: "Weekly", destinations: ["mail"], frequency: "weekly", weekday: 1, hour: 7, enabled: false },
    });
    expect(updated.body).toMatchObject({ name: "Weekly", weekday: 1, timeZone: "UTC", nextRunAt: null });
    expect((await api(`/api/apps/${appId}/alerts`)).body.digests).toEqual([updated.body]);
    expect((await api(`/api/apps/${appId}/digests/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(`/api/apps/${appId}/digests/${id}`, { method: "DELETE" })).status).toBe(404);
    const log = (await api("/api/audit?action=digest")).body.entries;
    expect(log.map((e: { action: string }) => e.action)).toEqual(["digest.delete", "digest.update", "digest.create"]);
    expect(JSON.stringify(log)).not.toContain("example.invalid/");
  });

  it("validates the schedule, the destinations and the limit of 10", async () => {
    for (const bad of [
      { timeZone: "Mars/Olympus" },
      { timeZone: "+02:00" },
      { hour: 24 },
      { frequency: "weekly" },
      { weekday: 1 },
      { frequency: "weekly", weekday: 8 },
      { destinations: [] },
      { frequency: "monthly" },
    ])
      expect((await digest(bad)).body).toEqual({ error: "Invalid digest" });
    expect((await digest({ destinations: ["nope"] })).body).toEqual({ error: "Unknown destination" });
    for (let i = 0; i < 10; i++) expect((await digest()).status).toBe(201);
    const eleventh = await digest();
    expect(eleventh.status).toBe(409);
    expect(eleventh.body).toEqual({ error: "An app can have at most 10 digests" });
  });

  it("lets read-only principals see digests but not change or send them", async () => {
    const id = (await digest()).body.id;
    const read = (await api("/api/access/tokens", { method: "POST", body: { name: "ci", scopes: ["read", "write"] } })).body
      .secret;
    expect((await api(`/api/apps/${appId}/alerts`, { bearer: read })).body.digests).toHaveLength(1);
    for (const [method, path] of [
      ["POST", ""],
      ["PUT", `/${id}`],
      ["DELETE", `/${id}`],
      ["POST", `/${id}/send`],
    ] as const)
      expect((await api(`/api/apps/${appId}/digests${path}`, { method, bearer: read, body: {} })).status).toBe(403);
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body.id;
    const scoped = (
      await api("/api/access/tokens", { method: "POST", body: { name: "one", scopes: ["read", "manage"], appIds: [other] } })
    ).body.secret;
    expect((await api(`/api/apps/${appId}/alerts`, { bearer: scoped })).status).toBe(404);
    // A digest is only reachable through its own app.
    expect((await api(`/api/apps/${other}/digests/${id}/send`, { method: "POST" })).status).toBe(404);
    expect((await api(`/api/apps/${other}/digests/${id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("removes digests and their deliveries with the app", async () => {
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    expect(rows()).toHaveLength(1);
    await api(`/api/apps/${appId}`, { method: "DELETE" });
    expect(rows()).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) n FROM alert_digests").get()).toMatchObject({ n: 0 });
  });

  it("drops the pending deliveries of a deleted digest", async () => {
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    await api(`/api/apps/${appId}/digests/${id}`, { method: "DELETE" });
    await dispatch();
    expect(sent).toHaveLength(0);
  });
});

// ───────── Scheduling ─────────

describe("scheduling", () => {
  it("never sends a past digest when one is created or edited", async () => {
    const id = (await digest()).body.id; // 12:00, after today's 9:00
    expect(app.digests.tick()).toBeNull();
    clock += DAY - 4 * HOUR; // 8:00 tomorrow
    await api(`/api/apps/${appId}/digests/${id}`, {
      method: "PUT",
      body: { name: "Team", destinations: ["hook"], frequency: "daily", hour: 7 },
    });
    expect(app.digests.tick()).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it("queues one digest per destination and period, also across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pulso-digest-"));
    const path = join(dir, "pulso.db");
    try {
      await setup(openDb(path));
      const id = (await digest({ destinations: ["hook", "mail"] })).body.id;
      clock = utc("2026-06-11T09:00:10Z");
      db.close();
      db = openDb(path);
      app = start(db);
      expect(app.digests.tick()).toBe("queued");
      expect(app.digests.tick()).toBeNull();
      db.close();
      db = openDb(path);
      app = start(db);
      expect(app.digests.tick()).toBeNull();
      // Even if the schedule were rewound, the outbox keeps one per destination and period.
      db.prepare("UPDATE alert_digests SET next_run_at = ? WHERE id = ?").run(utc("2026-06-11T09:00:00Z"), id);
      expect(app.digests.tick()).toBe("queued");
      expect(rows().map((r) => [r.destination, r.dedup_key])).toEqual([
        ["hook", `digest:${id}:2026-06-10:2026-06-10`],
        ["mail", `digest:${id}:2026-06-10:2026-06-10`],
      ]);
      await dispatch();
      await dispatch();
      expect(sent).toHaveLength(2);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends only the latest missed digest when it is less than 24 hours late", async () => {
    await digest();
    clock = utc("2026-06-15T10:00:00Z"); // four were missed
    expect(app.digests.tick()).toBe("queued");
    expect(app.digests.tick()).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(facts()).toMatchObject({ from: "2026-06-14", to: "2026-06-14" });
    expect((await api(`/api/apps/${appId}/alerts`)).body.digests[0].nextRunAt).toBe(utc("2026-06-16T09:00:00Z"));
  });

  it("skips a digest that is 24 hours late or more", async () => {
    await digest({ frequency: "weekly", weekday: 4 }); // Thursday, June 11
    clock = utc("2026-06-12T09:00:00Z");
    expect(app.digests.tick()).toBe("skipped");
    expect(rows()).toHaveLength(0);
    expect((await api(`/api/apps/${appId}/alerts`)).body.digests[0].nextRunAt).toBe(utc("2026-06-18T09:00:00Z"));
  });

  it("queues one digest per pass", async () => {
    await digest();
    await digest({ name: "Second" });
    clock = utc("2026-06-11T09:00:30Z");
    expect(app.digests.tick()).toBe("queued");
    expect(rows()).toHaveLength(1);
    expect(app.digests.tick()).toBe("queued");
    expect(app.digests.tick()).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it("does not queue a paused digest", async () => {
    await digest({ enabled: false });
    clock += DAY;
    expect(app.digests.tick()).toBeNull();
  });
});

// ───────── Content ─────────

describe("content", () => {
  const seed = (yesterday: number) => {
    createdAt(yesterday - 30 * DAY);
    const before = yesterday - DAY;
    session(before - 5 * DAY, "old");
    event(before - 5 * DAY, "checkout");
    purchase(before - 5 * DAY, 1);
    for (const user of ["u1", "u2"]) session(before, user);
    session(before, "u1", true);
    for (const user of ["u1", "u2", "u3"]) session(yesterday, user);
    session(yesterday, "u1", true);
    for (let i = 0; i < 4; i++) event(yesterday, "checkout");
    for (let i = 0; i < 2; i++) event(before, "checkout");
    event(yesterday, "signup");
    event(yesterday, "Home", "u1", "screen");
    issue(yesterday, "TypeError", "boom for ana@example.com", ["user-42", "user-43"]);
    issue(yesterday, "RangeError", "one", ["user-42"]);
    issue(yesterday, "Error", "two", [null]);
    issue(yesterday, "Error", "three", [null]);
    issue(before, "Error", "earlier", ["user-42"]);
    purchase(yesterday, 10);
    purchase(yesterday, -2.5);
    purchase(yesterday, 99, "SANDBOX");
    purchase(before, 5);
  };

  it("matches the dashboard's numbers and compares them with the period before", async () => {
    clock = nowMillis();
    const yesterday = Math.floor(clock / DAY) * DAY - DAY / 2;
    seed(yesterday);
    const id = (await digest()).body.id;
    expect((await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" })).status).toBe(202);
    const f = facts();
    expect(f).toMatchObject({
      test: true,
      timeZone: "UTC",
      from: isoDate(yesterday / DAY - 0.5),
      activeUsers: { value: 3, previous: 2, change: 50 },
      sessions: { value: 4, previous: 3, change: 33.3 },
      crashFreeSessions: { value: 75, previous: 66.67, change: 8.33 },
      newIssues: { value: 4, previous: 1, change: 300 },
      netRevenue: { value: 7.5, previous: 5, change: 50 },
      topEvents: [
        { name: "checkout", value: 4, previous: 2, change: 100 },
        { name: "signup", value: 1, previous: 0, change: null },
      ],
    });
    expect(f.topIssues).toHaveLength(3);
    expect(f.topIssues.slice(0, 2)).toEqual([
      { type: "TypeError", title: "boom for [email]", users: 2 },
      { type: "RangeError", title: "one", users: 1 },
    ]);

    // Nothing was recorded today, so the dashboard's last two days are exactly the digest's day.
    const overview = (await api(`/api/apps/${appId}/overview?days=2`)).body;
    expect(overview.kpis.activeUsers).toBe(f.activeUsers.value);
    expect(overview.kpis.sessions).toBe(f.sessions.value);
    expect(overview.kpis.crashFreeSessions * 100).toBe(f.crashFreeSessions.value);
    expect(overview.kpis.netRevenue).toBe(f.netRevenue.value);
    expect(overview.topEvents.map((e: any) => [e.name, e.count])).toEqual(f.topEvents.map((e: any) => [e.name, e.value]));
    const issues = (await api(`/api/apps/${appId}/issues?days=2`)).body;
    for (const top of f.topIssues) expect(issues.find((i: any) => i.type === top.type && i.users === top.users)).toBeDefined();
  });

  it("carries no personal data", async () => {
    clock = nowMillis();
    seed(Math.floor(clock / DAY) * DAY - DAY / 2);
    event(Math.floor(clock / DAY) * DAY - DAY / 2, "invite bob@example.com");
    const id = (await digest({ destinations: ["hook", "slack", "discord", "mail"] })).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    await dispatch();
    expect(sent).toHaveLength(4);
    const everything = sent.map((s) => s.body).join("\n") + rows()[0]?.payload;
    for (const secret of ["ana@example.com", "bob@example.com", "user-42", "secretFile"])
      expect(everything).not.toContain(secret);
  });

  it("says there is no data instead of 0% or an endless change", async () => {
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    const empty = { value: null, previous: null, change: null };
    expect(facts()).toMatchObject({
      activeUsers: empty,
      sessions: empty,
      crashFreeSessions: empty,
      newIssues: empty,
      topEvents: [],
      topIssues: [],
    });
    expect(facts()).not.toHaveProperty("netRevenue");
    const lines = describeNotification(JSON.parse(rows()[0]?.payload ?? "{}")).lines;
    expect(lines).toContain("Crash-free sessions: no data");
    expect(lines.join("\n")).not.toContain("%");
    expect(lines.join("\n")).not.toContain("revenue");
  });

  it("does not compare with a period the app was not sending data for", async () => {
    createdAt(clock - DAY - 2 * HOUR);
    session(clock - DAY, "u1");
    purchase(clock - DAY, 3);
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    expect(facts().sessions).toEqual({ value: 1, previous: null, change: null });
    expect(facts().netRevenue).toEqual({ value: 3, previous: null, change: null });
    expect(describeNotification(JSON.parse(rows()[0]?.payload ?? "{}")).lines).toContain("Sessions: 1 (no earlier data)");
  });

  it("does not compare issues that error retention has already deleted", async () => {
    createdAt(clock - 30 * DAY);
    session(clock - 10 * DAY, "u1");
    db.prepare("INSERT INTO app_privacy (app_id, errors_days, updated_at) VALUES (?, 2, ?)").run(appId, clock);
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    expect(facts().newIssues).toEqual({ value: 0, previous: null, change: null });
  });

  it("uses the existing envelope, signature and renderers", async () => {
    createdAt(clock - 30 * DAY);
    session(clock - 10 * DAY, "u1");
    event(clock - DAY, "a_<b>");
    const id = (await digest({ destinations: ["hook", "slack", "discord", "mail"], frequency: "weekly", weekday: 1 })).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    await dispatch();
    const to = (host: string) => sent.find((s) => s.url.includes(host)) as (typeof sent)[number];

    const hook = to("hooks.example.invalid");
    const body = JSON.parse(hook.body);
    expect(body).toMatchObject({
      type: "pulso.alert",
      version: 1,
      kind: "digest",
      app: { id: appId, name: "Shop" },
      title: "[Shop] Weekly digest (test)",
      url: `https://pulso.example.invalid/#/apps/${appId}/overview`,
      facts: { frequency: "weekly", from: "2026-06-03", to: "2026-06-09", timeZone: "UTC" },
    });
    expect(body.text).toStartWith("2026-06-03 to 2026-06-09 (UTC)\nChanges are against the 7 days before.");
    const timestamp = Number(hook.headers.get("x-pulso-timestamp"));
    expect(hook.headers.get("x-pulso-signature")).toBe(`sha256=${signature(SECRET, timestamp, hook.body)}`);

    expect(to("slack").body).toContain("Resumen semanal (prueba)");
    expect(to("slack").body).toContain("Sesiones: 0");
    expect(to("slack").body).toContain("a_&lt;b&gt;");
    expect(JSON.parse(to("discord").body).embeds[0].description).toContain("a\\_\\<b\\>");
    expect(JSON.parse(to("mail").body).subject).toBe("[Pulso] [Shop] Weekly digest (test)");

    const history = (await api(`/api/apps/${appId}/alerts`)).body.deliveries;
    expect(history[0]).toMatchObject({ kind: "digest", status: "sent", summary: "2026-06-03 to 2026-06-09 (UTC)" });
    const summary = async (query: string) => (await api(`/api/apps/${appId}/alerts${query}`)).body.deliveries[0].summary;
    expect(await summary("?locale=es")).toBe("Del 2026-06-03 al 2026-06-09 (UTC)");
    expect(await summary("?locale=fr")).toBe("2026-06-03 to 2026-06-09 (UTC)");
  });

  it("limits Send now like test notifications", async () => {
    const id = (await digest()).body.id;
    const send = () => api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    for (let i = 0; i < TEST_LIMIT - 1; i++) expect((await send()).status).toBe(202);
    await api(`/api/apps/${appId}/alerts/test`, { method: "POST", body: { destination: "hook" } });
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Too many test notifications. Try again later." });
    expect((await api(`/api/apps/${appId}/alerts/test`, { method: "POST", body: { destination: "hook" } })).status).toBe(429);
    expect(rows()).toHaveLength(TEST_LIMIT);
    clock += 11 * 60_000;
    expect((await send()).status).toBe(202);
  });
});

// ───────── Migration ─────────

describe("migration", () => {
  it("adds digests to an existing database without losing deliveries", () => {
    const dir = mkdtempSync(join(tmpdir(), "pulso-digest-"));
    const path = join(dir, "pulso.db");
    try {
      const old = new DatabaseSync(path);
      // The tables as they were before digests.
      old.exec(`
        CREATE TABLE apps (id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
          rc_webhook_auth TEXT NOT NULL, rc_signing_secret TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE alert_rules (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
          name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('new_issue', 'regression', 'crash_free', 'metric')),
          destinations TEXT NOT NULL, fatal_only INTEGER NOT NULL DEFAULT 0, threshold REAL, window_hours INTEGER,
          min_sessions INTEGER, enabled INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'ok', last_value REAL,
          last_evaluated_at INTEGER, last_fired_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          metric TEXT, event_name TEXT, condition TEXT, min_baseline REAL);
        CREATE TABLE alert_deliveries (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
          rule_id TEXT REFERENCES alert_rules(id) ON DELETE CASCADE, destination TEXT NOT NULL, kind TEXT NOT NULL,
          dedup_key TEXT NOT NULL, payload TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL,
          sent_at INTEGER, UNIQUE (destination, dedup_key));
        INSERT INTO apps VALUES ('a', 'Shop', 'pk_demo', 'auth', NULL, 1);
        INSERT INTO alert_rules (id, app_id, name, kind, destinations, created_at, updated_at)
          VALUES ('r', 'a', 'Rule', 'new_issue', '["hook"]', 1, 1);
        INSERT INTO alert_deliveries VALUES ('d1', 'a', 'r', 'hook', 'new_issue', 'r:x', '{}', 'sent', 1, NULL, NULL, 1, 2),
          ('d2', 'a', NULL, 'hook', 'test', 'test:y', '{}', 'pending', 0, 5, NULL, 3, NULL);
      `);
      const before = old.prepare("SELECT * FROM alert_deliveries ORDER BY id").all();
      old.close();
      openDb(path).close();
      const migrated = openDb(path);
      expect(migrated.prepare("SELECT * FROM alert_deliveries ORDER BY id").all()).toEqual(
        before.map((r) => Object.assign(Object.create(null), r, { digest_id: null })),
      );
      expect(migrated.prepare("SELECT COUNT(*) n FROM alert_digests").get()).toMatchObject({ n: 0 });
      expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      migrated.prepare("DELETE FROM apps WHERE id = 'a'").run();
      expect(migrated.prepare("SELECT COUNT(*) n FROM alert_deliveries").get()).toMatchObject({ n: 0 });
      migrated.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
