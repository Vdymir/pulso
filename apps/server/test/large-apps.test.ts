import { afterEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the upgrade test needs a real file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { type DB, openDb } from "../src/db.ts";
import { createMetrics, rangeOf } from "../src/metrics.ts";
import { DAY, nowMillis } from "../src/util.ts";

/** What keeps the dashboard fast for an app with millions of events and many thousands of purchases. */

const APP = "app";
let n = 0;

const seeded = (db: DB) => {
  db.prepare("INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES (?,?,?,?,?)").run(
    APP,
    "Large",
    "pk_demo",
    "auth",
    0,
  );
  const insert = {
    session: db.prepare(
      "INSERT INTO sessions (app_id, id, user_key, platform, started_at, last_seen, crashed) VALUES (?,?,?,?,?,?,?)",
    ),
    purchase: db.prepare(
      `INSERT INTO revenue_events (id, app_id, type, user_key, app_user_id, product_id, price_usd, ts, purchased_at, expiration_at, raw, received_at)
       VALUES (?,?,'INITIAL_PURCHASE',?,?,'pro',10,?,?,?,'{}',?)`,
    ),
  };
  return {
    session: (user: string | null, platform: string | null, at: number, crashed = 0) =>
      insert.session.run(APP, `s${n++}`, user, platform, at, at, crashed),
    purchase: (user: string | null, at: number) =>
      insert.purchase.run(`r${n++}`, APP, user, user ?? `rc${n}`, at, at, at + 30 * DAY, at),
  };
};

let folder: string | undefined;
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

describe("large apps", () => {
  it("counts the active subscribers whose sessions crashed in the period", () => {
    const db = openDb(":memory:");
    const add = seeded(db);
    const at = nowMillis() - DAY;
    for (const user of ["ana", "bo", "cleo"]) add.purchase(user, at);
    add.session("ana", "ios", at, 1);
    add.session("ana", "ios", at, 1);
    add.session("bo", "ios", at);
    add.session("cleo", "ios", at - 20 * DAY, 1);
    add.session("free", "ios", at, 1);
    const { kpis } = createMetrics(db).revenue(APP, rangeOf(7));
    expect(kpis.activeSubscriptions).toBe(3);
    expect(kpis.payersWithCrashes).toBe(1);
  });

  it("links every purchase to the usage of its buyer, and takes the latest known platform", () => {
    const db = openDb(":memory:");
    const add = seeded(db);
    const at = nowMillis() - DAY;
    add.session("ana", "android", at - 2000);
    add.session("ana", "ios", at - 1000);
    add.session("ana", null, at);
    add.session("bo", null, at);
    add.purchase("ana", at);
    add.purchase("ana", at);
    add.purchase("bo", at);
    add.purchase("never-opened", at);
    add.purchase(null, at);
    const revenue = createMetrics(db).revenue(APP, rangeOf(7));
    expect(revenue.coverage).toEqual({ revenueEvents: 5, linkedRevenueEvents: 3 });
    expect(revenue.byPlatform).toEqual([
      { key: "No usage data", revenue: 30 },
      { key: "ios", revenue: 20 },
    ]);
  });

  it("looks buyers up by user, and counts event names without reading the events table", () => {
    const db = openDb(":memory:");
    const add = seeded(db);
    add.purchase("ana", nowMillis() - DAY);
    const prepared = new Set<string>();
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      prepared.add(sql);
      return prepare(sql);
    };
    const metrics = createMetrics(db);
    metrics.overview(APP, rangeOf(30));
    metrics.payerAlerts(APP, rangeOf(30));
    const steps = [...prepared].flatMap((sql) =>
      (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((step) => ({ sql, detail: step.detail })),
    );
    const details = (part: string) => steps.filter((s) => s.sql.includes(part)).map((s) => s.detail);

    expect(details("SELECT name, COUNT(*)")).toContainEqual(
      expect.stringContaining("COVERING INDEX events_app_name_ts_user (app_id=? AND kind=?"),
    );
    expect(details("SELECT 1 FROM sessions")).toEqual([
      expect.stringContaining("COVERING INDEX sessions_app_user (app_id=? AND user_key=?)"),
    ]);
    expect(details("SELECT platform FROM sessions")).toEqual([
      expect.stringContaining("sessions_app_user (app_id=? AND user_key=?)"),
    ]);
    // Runs for each error, so it must not read the purchases of the whole app.
    const purchases = details("FROM errors e JOIN issues i").filter((d) => d.includes("revenue_app"));
    expect(purchases.length).toBeGreaterThan(0);
    for (const step of purchases) expect(step).toContain("revenue_app_user_ts (app_id=? AND user_key=?");
  });

  it("finds the rows of one user without reading the whole app", () => {
    const db = openDb(":memory:");
    const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
    // The first sign-in of an anonymous user moves their rows inside the transaction that stores the batch.
    for (const [table, index] of [
      ["events", "events_app_user"],
      ["sessions", "sessions_app_user"],
      ["errors", "errors_app_user"],
      ["perf", "perf_app_user"],
      ["rc_aliases", "rc_aliases_app_user"],
    ])
      expect(plan(`UPDATE ${table} SET user_key = 'u' WHERE app_id = 'a' AND user_key = 'anon'`)).toContainEqual(
        expect.stringContaining(`${index} (app_id=? AND user_key=?)`),
      );
    db.close();
  });

  it("replaces the narrower indexes of a database created by an earlier version", () => {
    folder = mkdtempSync(join(tmpdir(), "pulso-indexes-"));
    const path = join(folder, "pulso.db");
    const old = openDb(path);
    old.exec(`DROP INDEX events_app_name_ts_user; DROP INDEX sessions_app_user; DROP INDEX revenue_app_user_ts;
      CREATE INDEX events_app_name_ts ON events(app_id, kind, name, ts);
      CREATE INDEX events_anon ON events(app_id, anonymous_id);
      CREATE INDEX sessions_anon ON sessions(app_id, anonymous_id);
      CREATE INDEX sessions_user_latest ON sessions(app_id, user_key, last_seen DESC) WHERE platform IS NOT NULL;`);
    old.close();
    const db = openDb(path);
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map(
      (x) => x.name,
    );
    db.close();
    expect(indexes).toEqual(expect.arrayContaining(["events_app_name_ts_user", "sessions_app_user", "revenue_app_user_ts"]));
    expect(indexes).not.toContain("events_app_name_ts");
    expect(indexes).not.toContain("sessions_user_latest");
    expect(indexes).not.toContain("events_anon");
    expect(indexes).not.toContain("sessions_anon");
  });
});
