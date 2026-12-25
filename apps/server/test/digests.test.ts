import { beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- restarts and migrations need a database file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- restarts and migrations need a database file.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { DAY } from "../src/util.ts";
import {
  api,
  app,
  appId,
  daily,
  db,
  digest,
  dispatch,
  facts,
  fake,
  HOUR,
  reset,
  restart,
  rows,
  sent,
  setup,
  utc,
} from "./helpers/digests.ts";

beforeEach(reset);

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
    fake.clock = utc(from);
    await digest({ timeZone, hour });
    for (const end = fake.clock + 4 * DAY; fake.clock <= end; fake.clock += HOUR / 4) app.digests.tick();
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
    fake.clock += DAY - 4 * HOUR; // 8:00 tomorrow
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
      fake.clock = utc("2026-06-11T09:00:10Z");
      db.close();
      restart(path);
      expect(app.digests.tick()).toBe("queued");
      expect(app.digests.tick()).toBeNull();
      db.close();
      restart(path);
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
    fake.clock = utc("2026-06-15T10:00:00Z"); // four were missed
    expect(app.digests.tick()).toBe("queued");
    expect(app.digests.tick()).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(facts()).toMatchObject({ from: "2026-06-14", to: "2026-06-14" });
    expect((await api(`/api/apps/${appId}/alerts`)).body.digests[0].nextRunAt).toBe(utc("2026-06-16T09:00:00Z"));
  });

  it("skips a digest that is 24 hours late or more", async () => {
    await digest({ frequency: "weekly", weekday: 4 }); // Thursday, June 11
    fake.clock = utc("2026-06-12T09:00:00Z");
    expect(app.digests.tick()).toBe("skipped");
    expect(rows()).toHaveLength(0);
    expect((await api(`/api/apps/${appId}/alerts`)).body.digests[0].nextRunAt).toBe(utc("2026-06-18T09:00:00Z"));
  });

  it("queues one digest per pass", async () => {
    await digest();
    await digest({ name: "Second" });
    fake.clock = utc("2026-06-11T09:00:30Z");
    expect(app.digests.tick()).toBe("queued");
    expect(rows()).toHaveLength(1);
    expect(app.digests.tick()).toBe("queued");
    expect(app.digests.tick()).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it("does not queue a paused digest", async () => {
    await digest({ enabled: false });
    fake.clock += DAY;
    expect(app.digests.tick()).toBeNull();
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
