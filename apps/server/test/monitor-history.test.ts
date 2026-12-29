// What the history adds up to, with a clock that the tests move. Every case starts at several hours, some of them next
// to midnight UTC, because hours and days are cut there.
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { openDb } from "../src/db.ts";
import { bucketStart, HOUR } from "../src/monitor-history.ts";
import { HISTORY_LIMITS, monitorHistorySchema } from "../src/monitor-history-schemas.ts";
import { MONITOR_SCHEMA } from "../src/monitor-tables.ts";
import { DAY } from "../src/util.ts";
import { fails, MINUTE, monitorServer, SECOND, status, URL_OK } from "./helpers/monitors.ts";

const MIDNIGHT = Date.UTC(2026, 11, 29);
const HOURS = [
  ["at noon", MIDNIGHT - 12 * HOUR],
  ["just before midnight", MIDNIGHT - 90 * SECOND],
  ["at midnight", MIDNIGHT],
  ["just after midnight, on a leap day", Date.UTC(2028, 1, 29, 0, 0, 1)],
  ["when clocks change in Europe", Date.UTC(2027, 2, 28, 0, 59, 30)],
] as const;
/** What a check of this monitor stands for when no other follows: 60 s and 5%, its timeout of 10 s, and 5 s. */
const STANDS_FOR = 78 * SECOND;

const setup = async (at: number, settings: object = {}, options: Parameters<typeof monitorServer>[0] = {}) => {
  const s = await monitorServer({ ...options, clock: { now: at } });
  const appId = await s.createApplication("Shop");
  const serviceId = await s.service(appId);
  await s.tick();
  const { id } = await s.monitor(appId, serviceId, settings);
  const path = `/api/apps/${appId}/monitors/${id}`;
  const history = async (query = "days=1", server: Pick<typeof s, "call"> = s) => {
    const { body } = await server.call(`${path}/history?${query}`);
    expect(monitorHistorySchema.safeParse(body).error).toBeUndefined();
    // Whatever happened, the time of each bucket is told once.
    for (const [i, bucket] of body.buckets.entries()) {
      const size = body.bucketHours * HOUR;
      const length = Math.min(bucket.start + size, body.to) - Math.max(bucket.start, body.from);
      const { upMs, downMs, inconclusiveMs, pausedMs, unobservedMs } = bucket;
      expect(upMs + downMs + inconclusiveMs + pausedMs + unobservedMs).toBe(length);
      expect(bucket.start % size).toBe(0);
      if (i > 0) expect(bucket.start - body.buckets[i - 1].start).toBe(size);
    }
    return body;
  };
  const edit = (more: object) => s.call(path, "PUT", { name: "health", url: URL_OK, ...settings, ...more });
  return { ...s, appId, serviceId, id, path, history, edit };
};

describe.each(HOURS)("history that starts %s", (_name, at) => {
  it("adds up the time that each check stands for", async () => {
    const s = await setup(at);
    await s.pass(20 * MINUTE);
    s.network.serve = () => status(503);
    await s.pass(3 * MINUTE);
    s.network.serve = () => fails("timeout");
    await s.pass(MINUTE);
    s.network.serve = () => fails("no_network");
    await s.pass(5 * MINUTE);
    s.network.serve = () => status(200);
    await s.pass(11 * MINUTE + 30 * SECOND);
    // Checks at minutes 0 to 20, 3 and 1 that failed, 5 that say nothing, and 11 more.
    for (const query of ["days=1", "days=30"]) {
      const { totals, from, to } = await s.history(query);
      expect([from, to]).toEqual([at, s.clock.now]);
      expect(totals).toMatchObject({
        upMs: (20 + 11) * MINUTE + 30 * SECOND,
        downMs: 4 * MINUTE,
        inconclusiveMs: 5 * MINUTE,
        pausedMs: 0,
        unobservedMs: 0,
        checks: { ok: 32, failed: 4, inconclusive: 5 },
        reasons: { status: 3, timeout: 1, no_network: 5 },
        availabilityMissing: null,
      });
      expect(totals.availability).toBeCloseTo(31.5 / 35.5, 10);
      expect(totals.coverage).toBeCloseTo(35.5 / 40.5, 10);
    }
  });

  it("does not know what happened while Pulso was off, and does not repeat a check after a restart", async () => {
    const s = await setup(at);
    await s.pass(30 * MINUTE);
    const before = await s.history();
    const restarted = await monitorServer({ db: s.db, clock: s.clock });
    expect(await s.history("days=1", restarted)).toEqual(before);
    s.clock.now += 3 * HOUR;
    restarted.network.random = 0;
    await restarted.tick();
    const { totals } = await s.history("days=1", restarted);
    expect(totals).toMatchObject({
      upMs: 30 * MINUTE + STANDS_FOR,
      unobservedMs: 3 * HOUR - STANDS_FOR,
      checks: { ok: 32, failed: 0, inconclusive: 0 },
      availability: 1,
    });
    expect(totals.coverage).toBeCloseTo((30 * MINUTE + STANDS_FOR) / (3.5 * HOUR), 10);
  });

  it("tells pauses apart, also the one that is still on", async () => {
    const s = await setup(at);
    await s.pass(10 * MINUTE + 20 * SECOND);
    await s.edit({ paused: true });
    s.clock.now += 2 * HOUR;
    expect((await s.history()).totals).toMatchObject({
      upMs: 10 * MINUTE + 20 * SECOND,
      pausedMs: 2 * HOUR,
      unobservedMs: 0,
      availability: null,
      availabilityMissing: "few_checks",
    });
    s.network.random = 0;
    await s.edit({ paused: false });
    await s.pass(5 * MINUTE);
    const { totals, changes } = await s.history();
    expect(totals).toMatchObject({ upMs: 15 * MINUTE + 20 * SECOND, pausedMs: 2 * HOUR, unobservedMs: 0 });
    expect(changes.map((c: { kind: string }) => c.kind)).toEqual(["state", "resumed", "paused", "state"]);
  });

  it("weighs time and not checks when the interval changes", async () => {
    const s = await setup(at);
    s.network.serve = () => status(500);
    await s.pass(30 * MINUTE);
    await s.edit({ intervalSeconds: 600 });
    s.network.serve = () => status(200);
    await s.pass(5 * HOUR);
    const { totals, changes } = await s.history();
    // 31 checks that failed and 30 that did not, but half an hour against five. The first of the new ones came 15 s later.
    expect(totals.checks).toEqual({ ok: 30, failed: 31, inconclusive: 0 });
    expect(totals.unobservedMs).toBe(0);
    expect(totals.availability).toBeCloseTo((5 * HOUR - 15 * SECOND) / (5.5 * HOUR), 10);
    expect(changes.find((c: { kind: string }) => c.kind === "interval")).toMatchObject({ fromSeconds: 60, toSeconds: 600 });
  });

  it("never mixes two targets", async () => {
    const s = await setup(at);
    s.network.serve = () => status(500);
    await s.pass(25 * MINUTE);
    const changedAt = s.clock.now;
    await s.edit({ url: "https://api.example.invalid/v2", expectedStatus: ["204"] });
    s.network.serve = () => status(204);
    await s.pass(40 * MINUTE);
    for (const query of ["days=1", "days=90"]) {
      const now = await s.history(query);
      expect(now).toMatchObject({ target: 2, from: changedAt, totals: { downMs: 0, availability: 1 } });
      // The new target is asked 15 seconds after the last check of the old one, at the soonest.
      expect(now.totals).toMatchObject({ upMs: 40 * MINUTE - 15 * SECOND, unobservedMs: 15 * SECOND });
      expect(now.targets).toEqual([
        { target: 2, from: changedAt, to: s.clock.now },
        { target: 1, from: at, to: changedAt },
      ]);
      expect(now.changes).toContainEqual(
        expect.objectContaining({ kind: "target", at: changedAt, target: 2, fields: ["url", "expectedStatus"] }),
      );
      const before = await s.history(`${query}&target=1`);
      expect(before).toMatchObject({ from: at, to: changedAt, totals: { upMs: 0, downMs: 25 * MINUTE, availability: 0 } });
    }
    for (const target of ["3", "0", "x", ""]) expect((await s.call(`${s.path}/history?target=${target}`)).status).toBe(404);
    // A new name is still the same target.
    await s.call(s.path, "PUT", { name: "other", url: "https://api.example.invalid/v2", expectedStatus: ["204"] });
    expect((await s.history()).target).toBe(2);
  });

  it("tells each hour or day of UTC once, with its own part", async () => {
    const s = await setup(at, { intervalSeconds: 600 });
    await s.pass(26 * HOUR);
    const [hourly, daily] = [await s.history("days=7"), await s.history("days=8")];
    expect([hourly.bucketHours, daily.bucketHours]).toEqual([1, 24]);
    expect(hourly.buckets[0].start).toBe(bucketStart(at, 1));
    for (const day of daily.buckets) {
      const hours = hourly.buckets.filter((b: { start: number }) => bucketStart(b.start, 24) === day.start);
      const sum = (pick: (b: any) => number) => hours.reduce((total: number, b: any) => total + pick(b), 0);
      expect(sum((b) => b.upMs)).toBe(day.upMs);
      expect(sum((b) => b.checks.ok)).toBe(day.checks.ok);
    }
    expect(daily.totals).toMatchObject({ upMs: 26 * HOUR, unobservedMs: 0, availability: 1, coverage: 1 });
  }, 20_000);

  it("deletes what is older than the server keeps", async () => {
    const s = await setup(at, { intervalSeconds: 21_600 }, { historyDays: 10 });
    // A check each six hours, without looking at each second in between nor waiting for a random moment.
    s.network.random = 0;
    for (let i = 0; i < 80; i++) {
      await s.tick();
      s.clock.now += 6 * HOUR;
    }
    const rows = (hours: number) =>
      (s.db.prepare("SELECT start FROM monitor_history WHERE hours = ? ORDER BY start").all(hours) as { start: number }[]).map(
        (r) => r.start,
      );
    const today = bucketStart(s.clock.now, 24);
    const before = await s.history("days=10");
    expect(rows(24)[0]).toBeLessThan(today - 15 * DAY);
    await Effect.runPromise(s.app.pruneMonitors);
    expect(rows(24)[0]).toBe(today - 10 * DAY);
    expect(rows(1)[0]).toBeGreaterThanOrEqual(today - 9 * DAY);
    expect(await s.history("days=10")).toEqual(before);
    // It never tells more days than it keeps.
    expect((await s.history("days=365")).days).toBe(10);
    // Keeping more from now on does not turn what was deleted into time that nobody observed.
    const longer = await monitorServer({ db: s.db, clock: s.clock, historyDays: 365 });
    const later = await s.history("days=365", longer);
    expect(later.from).toBe(today - 10 * DAY);
    expect(await Effect.runPromise(s.app.pruneMonitors)).toBe(0);
  });
});

it("says no percentage when it knows almost nothing", async () => {
  const s = await setup(MIDNIGHT);
  expect((await s.history()).totals).toMatchObject({ availability: null, availabilityMissing: "few_checks", coverage: null });
  await s.pass(18 * MINUTE);
  expect((await s.history()).totals).toMatchObject({ availability: null, availabilityMissing: "few_checks", coverage: 1 });
  await s.pass(MINUTE);
  expect((await s.history()).totals).toMatchObject({ availability: 1, availabilityMissing: null });
  s.clock.now += 20 * HOUR;
  expect((await s.history()).totals).toMatchObject({ availability: null, availabilityMissing: "low_coverage" });
});

it("counts no check that does not count, and no time while the machine slept in one", async () => {
  const s = await setup(MIDNIGHT);
  await s.pass(5 * MINUTE);
  s.network.serve = () => {
    s.clock.now += 2 * HOUR;
    return status(500);
  };
  await s.pass(MINUTE);
  expect((await s.history()).totals).toMatchObject({
    upMs: 5 * MINUTE + STANDS_FOR,
    downMs: 0,
    checks: { ok: 6, failed: 0, inconclusive: 0 },
  });
});

it("survives a clock that goes back", async () => {
  const s = await setup(MIDNIGHT + 6 * HOUR);
  await s.pass(3 * HOUR);
  s.clock.now -= 2 * HOUR;
  await s.pass(30 * MINUTE);
  // `history` checks that no hour has more than 60 minutes.
  expect((await s.history()).totals.checks.ok).toBeGreaterThan(80);
  await s.pass(3 * HOUR);
  const { totals } = await s.history();
  expect(totals.coverage).toBeLessThanOrEqual(1);
  expect(totals.availability).toBe(1);
}, 20_000);

it("starts with the results that a database from before the history kept", async () => {
  const at = MIDNIGHT - 10 * MINUTE;
  const s = await setup(at);
  await s.monitor(s.appId, s.serviceId, { name: "new", paused: true });
  await s.pass(20 * MINUTE);
  s.network.serve = () => status(500);
  await s.pass(10 * MINUTE);
  for (const table of ["monitor_watch", "monitor_history", "monitor_changes", "monitor_certificates"])
    s.db.exec(`DROP TABLE ${table}`);
  s.db.exec(MONITOR_SCHEMA);
  const upgraded = await monitorServer({ db: s.db, clock: s.clock });
  // The last 20 results: 10 that went well and 10 that failed, the last of them right now.
  const { from, totals } = await s.history("days=1", upgraded);
  expect(from).toBe(s.clock.now - 19 * MINUTE);
  expect(totals).toMatchObject({ upMs: 10 * MINUTE, downMs: 9 * MINUTE, checks: { ok: 10, failed: 10, inconclusive: 0 } });
  const again = await monitorServer({ db: s.db, clock: s.clock });
  expect((await s.history("days=1", again)).totals).toEqual(totals);
  const paused = (await s.call(`/api/apps/${s.appId}/services`)).body.services[0].monitors.find((m: any) => m.name === "new");
  s.clock.now += HOUR;
  const empty = (await again.call(`/api/apps/${s.appId}/monitors/${paused.id}/history?days=1`)).body;
  expect(empty.totals).toMatchObject({ pausedMs: HOUR, unobservedMs: 0, availability: null });
});

it("limits what it keeps and answers of a monitor that changes all the time", async () => {
  const s = await setup(MIDNIGHT);
  for (let i = 0; i < 260; i++) {
    await s.edit({ paused: true, intervalSeconds: 60 + (i % 2) });
    await s.edit({ paused: false, url: `https://api.example.invalid/${i}` });
    s.clock.now += MINUTE;
  }
  const kinds = s.db.prepare("SELECT kind, COUNT(*) n FROM monitor_changes GROUP BY kind").all() as { n: number }[];
  expect(Math.max(...kinds.map(({ n }) => n))).toBeLessThanOrEqual(HISTORY_LIMITS.changesPerKind);
  const { changes, omittedChanges, targets, target } = await s.history();
  expect([changes.length, targets.length, target]).toEqual([HISTORY_LIMITS.changes, HISTORY_LIMITS.targets, 520]);
  expect(omittedChanges).toBeGreaterThan(500);
  expect(changes[0].at).toBeGreaterThanOrEqual(changes[1].at);
}, 20_000);

it("goes away with its monitor or its app, and only its readers see it", async () => {
  const s = await setup(MIDNIGHT);
  await s.pass(5 * MINUTE);
  const other = await s.createApplication("Other");
  expect((await s.call(`/api/apps/${other}/monitors/${s.id}/history`)).status).toBe(404);
  const token = async (appIds: string[], scopes: string[]) =>
    (await s.call("/api/access/tokens", "POST", { name: "t", scopes, appIds })).body.secret as string;
  expect((await s.call(`${s.path}/history`, "GET", undefined, await token([s.appId], ["read"]))).status).toBe(200);
  expect((await s.call(`${s.path}/history`, "GET", undefined, await token([other], ["read"]))).status).toBe(404);
  const rows = () =>
    ["monitor_watch", "monitor_history", "monitor_changes", "monitor_certificates"].map(
      (table) => (s.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n,
    );
  expect(
    rows()
      .slice(0, 3)
      .every((n) => n > 0),
  ).toBe(true);
  expect((await s.call(`/api/apps/${s.appId}`, "DELETE", { confirm: "Shop" })).status).toBeLessThan(300);
  expect(rows()).toEqual([0, 0, 0, 0]);
});

it("creates its tables in a database of its own", () => {
  const db = openDb(":memory:");
  expect(db.prepare("SELECT COUNT(*) n FROM monitor_history").get()).toEqual({ n: 0 });
  db.close();
});
