// When monitors are checked and what their results add up to, with a clock and a network that the tests move.
import { describe, expect, it } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { MONITOR_LIMITS } from "../src/monitor-schemas.ts";
import { fails, MINUTE, monitorServer, SECOND, START, status, URL_OK } from "./helpers/monitors.ts";

const setup = async (settings: object = {}, options: Parameters<typeof monitorServer>[0] = {}) => {
  const s = await monitorServer(options);
  const appId = await s.createApplication("Shop");
  const serviceId = await s.service(appId);
  // The first look after a start spreads what is due. Here there is nothing yet.
  await s.tick();
  const { id } = await s.monitor(appId, serviceId, settings);
  const path = `/api/apps/${appId}/monitors/${id}`;
  const now = async () => (await s.show(appId, id)).monitor;
  const edit = (more: object) => s.call(path, "PUT", { name: "health", url: URL_OK, ...settings, ...more });
  return { ...s, appId, serviceId, id, path, now, edit };
};
/** Starts what is due, and lets the test act while it runs. */
const during = async (s: Awaited<ReturnType<typeof setup>>, act: () => unknown) => {
  const gate = Deferred.makeUnsafe<void>();
  s.network.serve = () => Effect.andThen(Deferred.await(gate), status(500));
  const running = s.tick();
  await Bun.sleep(5);
  await act();
  Effect.runSync(Deferred.succeed(gate, undefined));
  return running;
};

describe("state", () => {
  it("changes only after several results in a row", async () => {
    const s = await setup();
    await s.tick();
    expect(await s.now()).toMatchObject({ state: "unknown", unknownReason: "confirming", successes: 1 });
    await s.pass(MINUTE);
    const up = await s.now();
    expect(up).toMatchObject({ state: "up", unknownReason: null, since: START + MINUTE });
    s.network.serve = () => status(503);
    await s.pass(2 * MINUTE);
    expect(await s.now()).toMatchObject({
      state: "up",
      failures: 2,
      lastResult: { outcome: "failed", reason: "status", status: 503 },
    });
    s.network.serve = () => status(200);
    await s.pass(MINUTE);
    s.network.serve = () => status(503);
    await s.pass(3 * MINUTE);
    expect(await s.now()).toMatchObject({ state: "down", failures: 3, since: START + 7 * MINUTE });
    s.network.serve = () => status(200);
    await s.pass(MINUTE);
    expect((await s.now()).state).toBe("down");
    await s.pass(MINUTE);
    expect((await s.now()).state).toBe("up");
  });

  it("is unknown, and not down, when Pulso could not look", async () => {
    const s = await setup();
    await s.pass(MINUTE);
    expect((await s.now()).state).toBe("up");
    s.network.serve = () => fails("no_network");
    await s.pass(2 * MINUTE);
    // One bad moment of this machine changes nothing.
    expect(await s.now()).toMatchObject({ state: "up", lastResult: { outcome: "inconclusive" } });
    await s.pass(3 * MINUTE);
    expect(await s.now()).toMatchObject({ state: "unknown", unknownReason: "no_network", since: null });
    s.network.dns = ["10.0.0.1"];
    await s.pass(MINUTE);
    const blocked = await s.now();
    expect(blocked).toMatchObject({ unknownReason: "blocked", lastResult: { status: null, durationMs: null } });
    expect(JSON.stringify(await s.show(s.appId, s.id))).not.toContain("10.0.0.1");
  });

  it("is stale without recent results, and what was before a gap is not in a row with what follows", async () => {
    const s = await setup();
    await s.pass(MINUTE);
    s.network.serve = () => status(500);
    await s.pass(2 * MINUTE);
    expect(await s.now()).toMatchObject({ state: "up", failures: 2 });
    s.clock.now += 5 * MINUTE;
    expect(await s.now()).toMatchObject({ state: "unknown", unknownReason: "stale" });
    await s.pass(MINUTE);
    expect(await s.now()).toMatchObject({ state: "unknown", unknownReason: "confirming", failures: 1 });
  });

  it("keeps a few results, newest first", async () => {
    const s = await setup();
    await s.pass(30 * MINUTE);
    const { results } = await s.show(s.appId, s.id);
    expect(results).toHaveLength(MONITOR_LIMITS.results);
    expect(results[0].at).toBeGreaterThan(results[1].at);
    expect(s.network.sent.length).toBeGreaterThan(MONITOR_LIMITS.results);
  });
});

describe("schedule", () => {
  it("keeps the interval, a little sooner or later each time", async () => {
    const s = await setup();
    s.network.random = 1;
    await s.tick();
    s.network.random = 0;
    await s.pass(5 * MINUTE);
    const gaps = s.network.sent.slice(1).map(({ at }, i) => (at - s.network.sent[i]!.at) / SECOND);
    expect(gaps).toEqual([63, 57, 57, 57, 57]);
  });

  it("sends nothing without monitors, while paused or with monitoring off", async () => {
    const none = await monitorServer();
    await none.pass(5 * MINUTE);
    expect(none.network.sent).toEqual([]);
    const paused = await setup({ paused: true });
    await paused.pass(5 * MINUTE);
    expect(await paused.now()).toMatchObject({ state: "paused", nextCheckAt: null });
    expect((await paused.call(`${paused.path}/check`, "POST")).status).toBe(409);
    expect(paused.network.sent).toEqual([]);

    const off = await monitorServer({ db: paused.db, clock: paused.clock, monitors: { enabled: false } });
    await paused.edit({ paused: false });
    await off.pass(5 * MINUTE);
    expect((await off.call(`${paused.path}/check`, "POST")).status).toBe(409);
    expect((await off.call(paused.path)).body.monitor).toMatchObject({ state: "unknown", unknownReason: "monitoring_off" });
    expect((await off.call(`/api/apps/${paused.appId}/services`)).body.monitoring.enabled).toBe(false);
    expect(off.network.sent).toEqual([]);
  });

  it("does not make up for missed checks after a restart or a sleep, and spreads the next ones", async () => {
    const s = await setup();
    for (let i = 0; i < 9; i++) await s.monitor(s.appId, s.serviceId, { name: `m${i}` });
    await s.pass(MINUTE);
    const restarted = await monitorServer({ db: s.db, clock: s.clock });
    let turn = 0;
    const spread = async (server: typeof restarted) => {
      server.network.sent.length = 0;
      s.clock.now += 8 * 60 * MINUTE;
      const from = s.clock.now;
      Object.defineProperty(server.network, "random", { get: () => (turn++ % 10) / 10, configurable: true });
      await server.tick();
      expect(server.network.sent.length).toBeLessThanOrEqual(1);
      await server.pass(55 * SECOND);
      // Each one once, however many were missed, and not together.
      expect(server.network.sent).toHaveLength(10);
      expect(new Set(server.network.sent.map(({ at }) => at)).size).toBe(10);
      expect(server.network.sent.every(({ at }) => at - from <= MINUTE)).toBe(true);
    };
    await spread(restarted);
    // The same process, after the machine slept.
    await spread(restarted);
  });

  it("comes back when the clock is set back", async () => {
    const s = await setup();
    await s.pass(MINUTE);
    s.clock.now -= 24 * 60 * MINUTE;
    s.network.sent.length = 0;
    await s.pass(2 * MINUTE);
    expect(s.network.sent.length).toBeGreaterThan(0);
  });

  it("never checks a monitor twice at once, not even from two processes", async () => {
    const s = await setup();
    const second = await monitorServer({ db: s.db, clock: s.clock });
    const both = await during(s, async () => {
      expect(await second.tick()).toEqual([]);
      s.clock.now += SECOND;
      expect(await s.tick()).toEqual([]);
      s.clock.now += 14 * SECOND;
      expect((await s.call(`${s.path}/check`, "POST")).status).toBe(429);
    });
    expect(both).toHaveLength(1);
    expect(s.network.sent.length + second.network.sent.length).toBe(1);
  });

  it("forgets the claim of a process that died, after a while", async () => {
    const s = await setup();
    s.db.prepare("UPDATE monitors SET claim = 'dead', claimed_until = ?").run(START + 45 * SECOND);
    await s.pass(44 * SECOND);
    expect(s.network.sent).toEqual([]);
    await s.pass(2 * SECOND);
    expect(s.network.sent).toHaveLength(1);
  });

  it("limits how many run at once, for an app and in total, without leaving any out", async () => {
    const s = await setup();
    const apps = [s.appId];
    for (let i = 0; i < 5; i++) apps.push(await s.createApplication(`App ${i}`));
    for (const appId of apps) {
      const serviceId = appId === s.appId ? s.serviceId : await s.service(appId);
      for (let i = 0; i < 8; i++)
        await s.monitor(appId, serviceId, { name: `m${i}`, url: `https://${appId.toLowerCase()}.example.invalid/` });
    }
    let running = 0;
    let most = 0;
    const byHost = new Map<string, number>();
    s.network.serve = ({ url }) =>
      Effect.gen(function* () {
        running++;
        most = Math.max(most, running);
        byHost.set(url.host, (byHost.get(url.host) ?? 0) + 1);
        yield* Effect.sleep("2 millis");
        running--;
        return yield* status(200);
      });
    await s.tick();
    expect(most).toBe(MONITOR_LIMITS.concurrentChecks);
    expect(Math.max(...byHost.values())).toBe(MONITOR_LIMITS.concurrentChecksPerApp);
    await s.pass(10 * SECOND);
    const checked = s.db.prepare("SELECT count(DISTINCT monitor_id) n FROM monitor_results").get() as { n: number };
    expect(checked.n).toBe(6 * 8 + 1);
  });

  it("limits the requests per minute of the server", async () => {
    const s = await setup();
    // More than the API lets anybody plan, as if the limits had been larger before.
    const row = s.db.prepare("SELECT * FROM monitors").get() as Record<string, string | number | null>;
    const copy = s.db.prepare(
      `INSERT INTO monitors (id, app_id, service_id, name, settings, interval_seconds, next_check_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 60, 0, 0, 0)`,
    );
    for (let i = 0; i < 600; i++) copy.run(`c${i}`, row.app_id!, row.service_id!, `c${i}`, row.settings!);
    await s.pass(3 * MINUTE);
    for (const { at } of s.network.sent) {
      const minute = s.network.sent.filter((x) => x.at > at - MINUTE && x.at <= at).length;
      expect(minute).toBeLessThanOrEqual(MONITOR_LIMITS.requestsPerMinute);
    }
    expect(s.network.sent.length).toBeGreaterThan(MONITOR_LIMITS.requestsPerMinute);
  });
});

describe("changes while a check runs", () => {
  it("make its result not count when it asked for something else", async () => {
    const s = await setup();
    await during(s, () => s.edit({ url: "https://new.example.invalid/" }));
    expect(await s.now()).toMatchObject({ unknownReason: "never_checked", failures: 0, lastResult: null });
    s.network.serve = () => status(200);
    await s.pass(20 * SECOND);
    expect(s.network.sent.at(-1)?.url).toBe("https://new.example.invalid/");
    expect(await s.now()).toMatchObject({ successes: 1 });
  });

  it("keep it after a new name", async () => {
    const s = await setup();
    await during(s, () => s.edit({ name: "other" }));
    expect(await s.now()).toMatchObject({ name: "other", failures: 1 });
  });

  it("drop it after a pause, also if it was resumed at once", async () => {
    const s = await setup();
    await during(s, async () => {
      await s.edit({ paused: true });
      await s.edit({ paused: false });
    });
    expect(await s.now()).toMatchObject({ failures: 0, lastResult: null });
  });

  it("drop it with the monitor", async () => {
    const s = await setup();
    expect(await during(s, () => s.call(s.path, "DELETE"))).toEqual([null]);
    expect(s.db.prepare("SELECT * FROM monitor_results").all()).toEqual([]);
  });

  it("do not let anybody send more requests by saving again and again", async () => {
    const s = await setup();
    await s.tick();
    for (let i = 0; i < 10; i++) {
      await s.edit({ url: `https://api.example.invalid/${i}` });
      await s.pass(SECOND);
    }
    expect(s.network.sent).toHaveLength(1);
    await s.pass(6 * SECOND);
    expect(s.network.sent).toHaveLength(2);
  });

  it("ignore a result that took longer than it may, because the machine slept", async () => {
    const s = await setup();
    expect(await during(s, () => (s.clock.now += 60 * MINUTE))).toEqual([null]);
    expect((await s.now()).lastResult).toBeNull();
  });
});

describe("checks that somebody asks for", () => {
  it("answer with the result, and are limited", async () => {
    const s = await setup();
    const check = (id = s.id) => s.call(`/api/apps/${s.appId}/monitors/${id}/check`, "POST");
    const first = await check();
    expect(first).toMatchObject({ status: 200, body: { monitor: { successes: 1 }, results: [{ outcome: "ok", status: 200 }] } });
    const again = await check();
    expect(again.status).toBe(429);
    expect(again.headers.get("retry-after")).toBe("15");
    s.clock.now += 15 * SECOND;
    expect((await check()).status).toBe(200);
    const others = [];
    for (let i = 0; i < 9; i++) others.push((await s.monitor(s.appId, s.serviceId, { name: `m${i}` })).id as string);
    const statuses = [];
    for (const id of others) statuses.push((await check(id)).status);
    expect(statuses).toEqual([...Array.from({ length: 8 }, () => 200), 429]);
  });
});

it("stops cleanly: it ends the running checks, frees them and keeps nothing of them", async () => {
  const s = await setup();
  let ended = 0;
  s.network.serve = () => Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => ended++)));
  const fiber = Effect.runFork(s.app.monitorRunner.start);
  for (let i = 0; i < 200 && s.network.sent.length === 0; i++) await Bun.sleep(5);
  expect(s.network.sent).toHaveLength(1);
  // The rest of the server does not wait for it.
  expect((await s.call("/health")).status).toBe(200);
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(ended).toBe(1);
  expect(s.db.prepare("SELECT claim, claimed_until FROM monitors").get()).toEqual({ claim: null, claimed_until: null });
  expect((await s.now()).lastResult).toBeNull();
});
