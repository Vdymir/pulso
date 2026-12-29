import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the migration needs a database file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the migration needs a database file.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CRASH_FREE_COOLDOWN_MS, createAlerts, METRIC_INTERVAL_MS, parseDestinations } from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { DAY, nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const HOUR = 3_600_000;
const destinations = parseDestinations(
  JSON.stringify([
    { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso" },
    { id: "discord", name: "Discord", type: "discord", url: "https://discord.com/api/webhooks/1/x", locale: "es" },
  ]),
);

let sent: { url: string; body: any }[];
let clock: number;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let appId: string;

const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

beforeEach(async () => {
  sent = [];
  clock = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => clock,
    alertDestinations: destinations,
    alertFetch: async (input, init) => {
      const request = new Request(String(input), init);
      sent.push({ url: request.url, body: JSON.parse(await request.text()) });
      return new Response(null, { status: 200 });
    },
  });
  appId = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
  createdDaysAgo(60);
});

const createdDaysAgo = (days: number) => db.prepare("UPDATE apps SET created_at = ? WHERE id = ?").run(clock - days * DAY, appId);

/** Inserts `n` rows `hoursAgo` before the test clock. */
const events = (n: number, hoursAgo: number, name = "checkout", kind = "track") => {
  const insert = db.prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < n; i++) insert.run(shortId(), appId, kind, name, clock - hoursAgo * HOUR, clock);
};
const sessions = (n: number, hoursAgo: number, user: (i: number) => string | null = () => shortId()) => {
  const insert = db.prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen) VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < n; i++) insert.run(appId, shortId(), user(i), clock - hoursAgo * HOUR, clock - hoursAgo * HOUR);
};
const errors = (n: number, hoursAgo: number) => {
  db.prepare(
    "INSERT OR IGNORE INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen) VALUES ('i', ?, 'f', 'E', 'm', 0, 0)",
  ).run(appId);
  const insert = db.prepare(
    "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled) VALUES (?, ?, 'i', ?, 'E', 'm', 0, 1)",
  );
  for (let i = 0; i < n; i++) insert.run(shortId(), appId, clock - hoursAgo * HOUR);
};
const purchase = (price: number, hoursAgo: number, environment: string | null = "PRODUCTION") =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, environment, price_usd, ts, raw, received_at) VALUES (?, ?, 'RENEWAL', ?, ?, ?, '{}', ?)",
    )
    .run(shortId(), appId, environment, price, clock - hoursAgo * HOUR, clock);
/** Data older than every window, so the app counts as already sending. */
const history = () => sessions(1, 20 * 24);

const rule = (body: Record<string, unknown>) =>
  api(`/api/apps/${appId}/alerts`, { method: "POST", body: { name: "M", kind: "metric", destinations: ["hook"], ...body } });
const state = async () => (await api(`/api/apps/${appId}/alerts`)).body.rules[0];
const kinds = () =>
  (db.prepare("SELECT kind FROM alert_deliveries ORDER BY created_at, rowid").all() as { kind: string }[]).map((d) => d.kind);
/** Moves the clock past the evaluation interval and evaluates. */
const later = (ms = METRIC_INTERVAL_MS) => {
  clock += ms;
  app.alerts.evaluate();
};

describe("metric rules", () => {
  it("fires above a threshold once, recovers, and respects the cooldown", async () => {
    await rule({ metric: "errors", condition: "above", threshold: 2, windowHours: 1 });
    errors(2, 0);
    app.alerts.evaluate();
    expect(await state()).toMatchObject({ state: "ok", lastValue: 2 });
    errors(1, 0);
    later();
    later();
    expect(kinds()).toEqual(["metric"]);
    expect(await state()).toMatchObject({ state: "firing", lastValue: 3 });

    later(HOUR); // The errors leave the window.
    expect(kinds()).toEqual(["metric", "metric_recovered"]);
    errors(3, 0);
    later();
    expect(kinds()).toEqual(["metric", "metric_recovered", "metric"]);
  });

  it("does not alert again within the cooldown", async () => {
    await rule({ metric: "errors", condition: "above", threshold: 0, windowHours: 1 });
    errors(1, 0);
    app.alerts.evaluate();
    db.exec("DELETE FROM errors");
    later();
    errors(1, 0);
    later();
    expect(kinds()).toEqual(["metric", "metric_recovered"]);
    later(CRASH_FREE_COOLDOWN_MS - 2 * METRIC_INTERVAL_MS);
    expect(kinds()).toEqual(["metric", "metric_recovered", "metric"]);
  });

  it("evaluates each rule at most every 5 minutes, and at once after what it watches changes", async () => {
    const id = (await rule({ metric: "sessions", condition: "above", threshold: 0 })).body.id;
    app.alerts.evaluate();
    const evaluated = (await state()).lastEvaluatedAt;
    sessions(1, 0);
    later(METRIC_INTERVAL_MS - 1);
    expect((await state()).lastEvaluatedAt).toBe(evaluated);
    expect(kinds()).toEqual([]);
    later(1);
    expect(kinds()).toEqual(["metric"]);

    const body = { name: "M", kind: "metric", destinations: ["hook"], metric: "sessions", condition: "above", threshold: 5 };
    const updated = await api(`/api/apps/${appId}/alerts/${id}`, { method: "PUT", body });
    expect(updated.body).toMatchObject({ state: "ok", lastValue: null, lastEvaluatedAt: null });
    app.alerts.evaluate();
    expect((await state()).lastValue).toBe(1);
  });

  it("fires below a threshold when events with a name stop, ignoring screens and other names", async () => {
    history();
    await rule({ metric: "events", eventName: "checkout", condition: "below", threshold: 1, windowHours: 2 });
    events(5, 1, "checkout", "screen");
    events(5, 1, "other");
    events(5, 3);
    app.alerts.evaluate();
    expect(await state()).toMatchObject({ state: "firing", lastValue: 0, eventName: "checkout" });
    events(1, 0);
    later();
    expect(kinds()).toEqual(["metric", "metric_recovered"]);
  });

  it("fires when a metric drops against the same window a week earlier", async () => {
    history();
    await rule({ metric: "events", condition: "drops", threshold: 50, windowHours: 1 });
    events(40, 7 * 24 + 0.5);
    events(100, 6 * 24); // Outside both windows.
    events(10, 0.5);
    events(11, 0.5, "Home", "screen");
    app.alerts.evaluate();
    expect(await state()).toMatchObject({ state: "ok", lastValue: -47.5, minBaseline: 20 });
    db.prepare("DELETE FROM events WHERE kind = 'screen'").run();
    later();
    expect(kinds()).toEqual(["metric"]);
    await Effect.runPromise(app.alerts.dispatch());
    expect(sent[0]?.body).toMatchObject({
      kind: "metric",
      facts: { metric: "events", condition: "drops", threshold: 50, windowHours: 1, value: 10, baseline: 40, change: -75 },
    });
    expect(sent[0]?.body.text).toBe("Events in the last 1 h: 10, down 75% from 40 a week earlier (alerts on a drop of 50%)");
    events(30, 0);
    later();
    expect(kinds()).toEqual(["metric", "metric_recovered"]);
  });

  it("fires when active users rise, counting each user once", async () => {
    history();
    await rule({ metric: "active_users", condition: "rises", threshold: 100, minBaseline: 2, destinations: ["discord"] });
    sessions(3, 7 * 24 + 1, (i) => `u${i % 2}`);
    sessions(8, 1, (i) => `u${i % 3}`);
    app.alerts.evaluate();
    expect(kinds()).toEqual([]);
    sessions(1, 1);
    later();
    expect(kinds()).toEqual(["metric"]);
    await Effect.runPromise(app.alerts.dispatch());
    expect(sent[0]?.body.embeds[0].description).toBe(
      "Usuarios activos en las últimas 24 h: 4, suben un 100\u00a0% desde 2 una semana antes \\(avisa al subir un 100\u00a0%\\)",
    );
  });

  it("uses net production revenue: refunds count against it and sandbox does not", async () => {
    purchase(1, 20 * 24);
    await rule({ metric: "revenue", condition: "below", threshold: 50 });
    purchase(60, 1);
    purchase(-20, 1);
    purchase(500, 1, "SANDBOX");
    purchase(5, 1, null);
    app.alerts.evaluate();
    expect(await state()).toMatchObject({ state: "firing", lastValue: 45 });
  });

  it("does not evaluate drops and rises with a small baseline, and keeps its state", async () => {
    history();
    await rule({ metric: "sessions", condition: "drops", threshold: 10 });
    sessions(19, 7 * 24 + 1);
    app.alerts.evaluate();
    expect(await state()).toMatchObject({ state: "ok", lastValue: null });
    sessions(1, 7 * 24 + 1);
    later();
    expect(await state()).toMatchObject({ state: "firing", lastValue: -100 });
    db.prepare("DELETE FROM sessions WHERE started_at < ? AND started_at > ?").run(clock - 7 * DAY, clock - 9 * DAY);
    later(2 * HOUR);
    expect(await state()).toMatchObject({ state: "firing", lastValue: null });
    expect(kinds()).toEqual(["metric"]);
  });

  it("does not fire below or drops for an app that has not been sending long enough", async () => {
    await rule({ metric: "events", condition: "below", threshold: 10 });
    await rule({ metric: "events", condition: "drops", threshold: 10, minBaseline: 1 });
    await rule({ metric: "revenue", condition: "below", threshold: 10 });
    const states = () =>
      (db.prepare("SELECT state FROM alert_rules ORDER BY rowid").all() as { state: string }[]).map((r) => r.state);

    app.alerts.evaluate(); // No data at all.
    expect(kinds()).toEqual([]);
    events(3, 23); // Less than a window.
    events(30, 7 * 24 + 1); // Inside the earlier window, but not covering it.
    db.prepare("DELETE FROM events WHERE ts < ?").run(clock - 2 * DAY);
    later();
    expect(kinds()).toEqual([]);

    events(1, 2 * 24); // Covers one window, not a week plus a window.
    later();
    expect(states()).toEqual(["firing", "ok", "ok"]); // Revenue never arrived.

    events(30, 7 * 24);
    events(1, 9 * 24);
    later();
    expect(states()).toEqual(["firing", "firing", "ok"]);

    // Old timestamps flushed by an offline queue do not make a new app old.
    createdDaysAgo(0);
    await rule({ metric: "events", condition: "below", threshold: 10 });
    later();
    expect(states().at(-1)).toBe("ok");
  });

  it("validates metric rules", async () => {
    const base = { metric: "events", condition: "above", threshold: 1 };
    for (const bad of [
      { metric: "crashes" },
      { condition: "equals" },
      { metric: "sessions", eventName: "x" },
      { eventName: "  " },
      { threshold: -1 },
      { threshold: undefined },
      { condition: "drops", threshold: 0 },
      { condition: "drops", threshold: 101 },
      { windowHours: 0 },
      { windowHours: 169 },
      { minBaseline: 0 },
    ])
      expect(await rule({ ...base, ...bad })).toEqual({ status: 400, body: { error: "Invalid alert rule" } });
    expect((await rule({ ...base, metric: "revenue", condition: "below", threshold: -10 })).status).toBe(201);
    expect((await rule({ ...base, condition: "rises", threshold: 300 })).body).toMatchObject({
      windowHours: 24,
      minBaseline: 20,
    });
    const absolute = (await rule({ ...base, minBaseline: 5 })).body;
    expect(absolute).not.toHaveProperty("minBaseline");
    expect(absolute).not.toHaveProperty("eventName");
    expect(absolute).not.toHaveProperty("fatalOnly");
  });

  it("reads only index ranges of its windows", () => {
    // Plans of the statements the alerts module prepares, not of a copy of their SQL.
    const prepared: string[] = [];
    const spy = openDb(":memory:");
    const prepare = spy.prepare.bind(spy);
    spy.prepare = (sql: string) => {
      prepared.push(sql);
      return prepare(sql);
    };
    createAlerts(spy, { destinations: [], publicUrl: "https://example.invalid", audit: app.audit });
    const plans = prepared
      .filter((sql) => / v FROM (events|sessions|errors|revenue_events) /.test(sql))
      .map((sql) => (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join("; "));
    const covering = "COVERING INDEX";
    expect(plans).toEqual([
      expect.stringContaining("INDEX events_app_ts (app_id=? AND ts>? AND ts<?)"),
      expect.stringContaining(`${covering} events_app_name_ts_user (app_id=? AND kind=? AND name=? AND ts>? AND ts<?)`),
      expect.stringContaining(`${covering} sessions_app_started (app_id=? AND started_at>? AND started_at<?)`),
      expect.stringContaining("INDEX sessions_app_started (app_id=? AND started_at>? AND started_at<?)"),
      expect.stringContaining(`${covering} errors_app_ts (app_id=? AND ts>? AND ts<?)`),
      expect.stringContaining("INDEX revenue_app_ts (app_id=? AND ts>? AND ts<?)"),
      expect.stringContaining(`${covering} sessions_app_started (app_id=?)`),
      expect.stringContaining(`${covering} events_app_ts (app_id=?)`),
      expect.stringContaining(`${covering} errors_app_ts (app_id=?)`),
      expect.stringContaining("INDEX revenue_app_ts (app_id=?)"),
    ]);
  });
});

describe("alert_rules migration", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pulso-alerts-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A database with alert tables as they shipped before metric rules. */
  const oldDatabase = (path: string) => {
    const old = openDb(path);
    old.exec(`DROP TABLE alert_deliveries;
      DROP TABLE alert_rules;
      CREATE TABLE alert_rules (
        id TEXT PRIMARY KEY,
        app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('new_issue', 'regression', 'crash_free')),
        destinations TEXT NOT NULL,
        fatal_only INTEGER NOT NULL DEFAULT 0,
        threshold REAL,
        window_hours INTEGER,
        min_sessions INTEGER,
        enabled INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL DEFAULT 'ok',
        last_value REAL,
        last_evaluated_at INTEGER,
        last_fired_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX alert_rules_app_kind ON alert_rules(app_id, kind);
      CREATE TABLE alert_deliveries (
        id TEXT PRIMARY KEY,
        app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        rule_id TEXT REFERENCES alert_rules(id) ON DELETE CASCADE,
        destination TEXT NOT NULL,
        kind TEXT NOT NULL,
        dedup_key TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        sent_at INTEGER,
        UNIQUE (destination, dedup_key)
      );
      CREATE INDEX alert_deliveries_due ON alert_deliveries(status, next_attempt_at);
      CREATE INDEX alert_deliveries_app ON alert_deliveries(app_id, created_at);
      CREATE INDEX alert_deliveries_rule ON alert_deliveries(rule_id, created_at);
      INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_demo', 'x', 1);
      INSERT INTO alert_rules VALUES ('r1', 'a', 'Crash-free', 'crash_free', '["hook"]', 0, 99.5, 12, 50, 1, 'firing', 97, 3, 2, 1, 1);
      INSERT INTO alert_rules VALUES ('r2', 'a', 'New', 'new_issue', '["hook"]', 1, NULL, NULL, NULL, 0, 'ok', NULL, NULL, NULL, 1, 1);
      INSERT INTO alert_deliveries VALUES ('d1', 'a', 'r1', 'hook', 'crash_free', 'r1:k', '{}', 'sent', 1, NULL, NULL, 2, 2);
      INSERT INTO alert_deliveries VALUES ('d2', 'a', 'r2', 'hook', 'new_issue', 'r2:k', '{}', 'pending', 0, 5, NULL, 2, NULL);`);
    old.close();
  };

  const snapshot = (opened: DatabaseSync) => ({
    rules: opened.prepare("SELECT * FROM alert_rules ORDER BY id").all(),
    deliveries: opened.prepare("SELECT * FROM alert_deliveries ORDER BY id").all(),
    schema: opened.prepare("SELECT name, sql FROM sqlite_master WHERE tbl_name LIKE 'alert%' ORDER BY name").all(),
  });

  it("rebuilds an old table keeping rules, state, deliveries, indexes and foreign keys", () => {
    const path = join(dir, "old.db");
    oldDatabase(path);
    const raw = new DatabaseSync(path);
    const before = snapshot(raw);
    raw.close();

    const migrated = openDb(path);
    const after = snapshot(migrated);
    const added = {
      metric: null,
      event_name: null,
      condition: null,
      min_baseline: null,
      min_action: null,
      service_settings: null,
    };
    expect(after.rules).toEqual(before.rules.map((r) => ({ ...r, ...added })));
    // Digests added a nullable column, a table and indexes afterwards; nothing that was there is lost.
    expect(after.deliveries).toEqual(before.deliveries.map((d) => ({ ...d, digest_id: null })));
    expect(after.schema.map((s) => s.name)).toEqual(expect.arrayContaining(before.schema.map((s) => s.name)));
    expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(migrated.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(migrated.prepare("PRAGMA foreign_key_list(alert_deliveries)").all()).toContainEqual(
      expect.objectContaining({ table: "alert_rules", from: "rule_id", on_delete: "CASCADE" }),
    );
    migrated.close();

    const again = openDb(path);
    expect(snapshot(again)).toEqual(after);
    again.prepare("UPDATE alert_rules SET kind = 'metric' WHERE id = 'r2'").run();
    again.prepare("UPDATE alert_rules SET kind = 'release', min_action = 'pause' WHERE id = 'r2'").run();
    again.prepare("DELETE FROM alert_rules WHERE id = 'r1'").run();
    expect(again.prepare("SELECT id FROM alert_deliveries").all()).toEqual([{ id: "d2" }]);
    again.close();
  });
});
