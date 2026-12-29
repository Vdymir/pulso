// The life of an incident: when it begins and ends, and what happens when nobody can see it.
import { describe, expect, it } from "bun:test";
import { contracts } from "../src/protocol.ts";
import { INCIDENT_LIMITS } from "../src/service-incident-schemas.ts";
import { watch, watchedService } from "./helpers/incidents.ts";
import { fails, MINUTE, monitorServer, SECOND, START } from "./helpers/monitors.ts";

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Up at START and at each minute. The first failure is at minute 5, and the third confirms it at minute 7. */
const fallen = async (options: Parameters<typeof watchedService>[0] = {}) => {
  const s = await watchedService(options);
  await s.run(4 * MINUTE + 30 * SECOND);
  const start = s.clock.now + 30 * SECOND;
  s.down();
  await s.run(3 * MINUTE);
  return { ...s, start };
};
/** The checks of a machine that slept: nothing ran meanwhile. */
const sleep = (s: { clock: { now: number } }, ms: number) => void (s.clock.now += ms);

describe("an incident", () => {
  it("goes from the first failure to the first success, and not from when they were confirmed", async () => {
    const s = await watchedService();
    await s.run(4 * MINUTE + 30 * SECOND);
    s.down();
    await s.run(MINUTE + 30 * SECOND);
    // Two failures are not enough.
    expect(await s.list()).toEqual({ open: 0, incidents: [], next: null });
    await s.run(MINUTE);
    const [open] = await s.incidents();
    const start = START + 5 * MINUTE;
    expect(open).toMatchObject({
      state: "down",
      service: "checkout-api",
      environment: "production",
      monitor: "health",
      startedAt: start,
      startedExact: true,
      detectedAt: start + 2 * MINUTE,
      lastOkAt: start - MINUTE,
      endedAt: null,
      failures: 3,
      reasons: { status: 3 },
      first: { reason: "status", status: 503 },
      inMaintenance: false,
      acknowledged: null,
    });
    const { monitor } = await s.show(s.appId, s.id);
    expect(monitor.incident).toEqual({ id: open.id, startedAt: start, acknowledged: false });
    s.network.serve = () => fails("timeout");
    await s.run(3 * MINUTE);
    s.up();
    await s.run(2 * MINUTE);
    const [ended] = await s.incidents();
    expect(ended).toMatchObject({
      id: open.id,
      state: "ended",
      endReason: "recovered",
      endedAt: start + 6 * MINUTE,
      downMs: 6 * MINUTE,
      upMs: 0,
      unobservedMs: 0,
      failures: 6,
      reasons: { status: 3, timeout: 3 },
      last: { reason: "timeout", status: null },
    });
    const found = await s.detail(open.id);
    expect(found.timeline.map((x: any) => [x.kind, x.at])).toEqual([["recovered", start + 6 * MINUTE]]);
    expect(contracts.serviceIncident.safeParse(found).error).toBeUndefined();
    expect(contracts.serviceIncidents.safeParse(await s.list()).error).toBeUndefined();
    expect((await s.show(s.appId, s.id)).monitor.incident).toBeNull();
  });

  it("goes on with the same one when it falls again soon, and is another one after that", async () => {
    const s = await fallen();
    s.up();
    await s.run(10 * MINUTE);
    s.down();
    await s.run(10 * MINUTE);
    s.up();
    await s.run(5 * MINUTE);
    const [only, ...others] = await s.incidents();
    expect(others).toEqual([]);
    expect(only).toMatchObject({ startedAt: s.start, reopened: 1, upMs: 10 * MINUTE, unobservedMs: 0, downMs: 13 * MINUTE });
    expect(only.endedAt - only.startedAt).toBe(23 * MINUTE);
    expect((await s.detail(only.id)).timeline.map((x: any) => x.kind)).toEqual(["recovered", "reopened", "recovered"]);
    await s.run(INCIDENT_LIMITS.reopenMs);
    s.down();
    await s.run(5 * MINUTE);
    const all = await s.incidents();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ state: "down", reopened: 0 });
  });

  it("keeps a bounded timeline however much it flaps", async () => {
    const s = await fallen();
    for (let i = 0; i < 45; i++) {
      s.up();
      await s.run(3 * MINUTE);
      s.down();
      await s.run(4 * MINUTE);
    }
    const [only, ...others] = await s.incidents();
    expect(others).toEqual([]);
    expect(only.reopened).toBe(45);
    expect((await s.detail(only.id)).timeline).toHaveLength(INCIDENT_LIMITS.changes);
  }, 20_000);

  it("is never two for the same outage, whatever writes", async () => {
    const s = await fallen();
    const copy = () =>
      s.db.exec(
        `INSERT INTO service_incidents (id, app_id, monitor_id, service_id, service, environment, monitor, target, started_at,
           started_exact, detected_at, last_failure_at, failures, reasons, in_maintenance)
         SELECT id || '2', app_id, monitor_id, service_id, service, environment, monitor, target, started_at, 1, detected_at,
           last_failure_at, 1, '{}', 0 FROM service_incidents`,
      );
    expect(copy).toThrow(/UNIQUE/);
    // Another process on the same database, with its own runner.
    const two = watch(await monitorServer({ db: s.db, clock: s.clock }), s);
    s.up();
    two.down();
    for (let i = 0; i < 20 * 60; i++) {
      s.clock.now += SECOND;
      await Promise.all([s.tick(), two.tick()]);
    }
    expect(s.count("service_incidents WHERE ended_at IS NULL")).toBeLessThanOrEqual(1);
    expect(s.count("service_incidents")).toBe(1);
  });
});

describe("what nobody saw", () => {
  it("is not told as an outage when checks could not look", async () => {
    const s = await fallen();
    s.blind();
    await s.run(10 * MINUTE);
    const [open] = await s.incidents();
    expect(open.state).toBe("unknown");
    s.down();
    await s.run(3 * MINUTE);
    const [again] = await s.incidents();
    expect(again).toMatchObject({ id: open.id, state: "down" });
    // A check stands for its interval and a margin: 63 + 10 + 5 seconds.
    expect(again.unobservedMs).toBe(11 * MINUTE - 78 * SECOND);
    s.up();
    await s.run(2 * MINUTE);
    const [ended] = await s.incidents();
    expect(ended.downMs + ended.unobservedMs).toBe(ended.endedAt - ended.startedAt);
    const { timeline } = await s.detail(open.id);
    expect(timeline.map((x: any) => x.kind)).toEqual(["unobserved", "recovered"]);
    expect(timeline[0].at - timeline[0].from).toBe(again.unobservedMs);
  });

  it("is kept apart when Pulso slept or restarted, and the incident goes on until a check says otherwise", async () => {
    const s = await fallen();
    sleep(s, 5 * HOUR);
    expect((await s.incidents())[0]).toMatchObject({ state: "unknown", unobservedMs: 0 });
    const after = watch(await monitorServer({ db: s.db, clock: s.clock }), s);
    after.up();
    const back = s.clock.now;
    await after.run(3 * MINUTE);
    const [ended] = await after.incidents();
    expect(ended).toMatchObject({ endReason: "recovered", startedAt: s.start });
    expect(ended.endedAt).toBeGreaterThan(back);
    // Two minutes of failures, and the time that the last one stands for.
    expect(ended.downMs).toBe(2 * MINUTE + 78 * SECOND);
    expect(ended.unobservedMs).toBe(ended.endedAt - ended.startedAt - ended.downMs);
  });

  it("does not count when a success in the middle was not enough and then nobody watched", async () => {
    const s = await fallen();
    sleep(s, HOUR);
    s.up();
    await s.run(MINUTE);
    await s.edit({ paused: true });
    expect((await s.incidents())[0]).toMatchObject({ endReason: "paused", downMs: 2 * MINUTE, unobservedMs: 0 });
  });

  it("ends the incident at the last failure after a day without results", async () => {
    const s = await fallen();
    sleep(s, DAY + HOUR);
    await s.notify();
    const [lost] = await s.incidents();
    expect(lost).toMatchObject({ state: "ended", endReason: "unobserved", endedAt: s.start + 2 * MINUTE, downMs: 2 * MINUTE });
    // Still down: it is another incident, because nobody knows what happened in between.
    await s.run(4 * MINUTE);
    const all = await s.incidents();
    expect(all.map((x) => x.state)).toEqual(["down", "ended"]);
    expect(all[0].startedAt).toBeGreaterThan(s.clock.now - 5 * MINUTE);
  });

  it("gives the same answer when the check comes before the sweep", async () => {
    const s = await fallen();
    sleep(s, DAY + HOUR);
    s.up();
    await s.tick();
    await s.pass(3 * MINUTE);
    expect(await s.incidents()).toMatchObject([{ endReason: "unobserved", endedAt: s.start + 2 * MINUTE }]);
  });

  it("waits three intervals for a monitor that is checked once a day", async () => {
    const s = await watchedService({ settings: { intervalSeconds: 86_400 } });
    s.down();
    for (let i = 0; i < 4; i++) {
      sleep(s, DAY);
      await s.run(MINUTE);
    }
    const [open] = await s.incidents();
    expect(open).toMatchObject({ state: "down", endedAt: null });
    await s.notify();
    expect((await s.incidents())[0]).toMatchObject({ id: open.id, state: "down" });
  });
});

describe("a monitor that changes during an incident", () => {
  it("ends it when it is paused or asks for something else, without saying that it recovered", async () => {
    const s = await fallen();
    await s.edit({ paused: true });
    expect((await s.incidents())[0]).toMatchObject({ state: "ended", endReason: "paused", endedAt: s.start + 2 * MINUTE });
    await s.edit({ paused: false });
    await s.run(3 * MINUTE);
    // It went on after the pause: another incident, although it is less than 30 minutes later.
    expect((await s.incidents()).map((x) => x.state)).toEqual(["down", "ended"]);
    await s.edit({ expectedStatus: ["503"] });
    expect((await s.incidents())[0]).toMatchObject({ endReason: "target_changed" });
    await s.run(3 * MINUTE);
    expect(await s.list()).toMatchObject({ open: 0 });
  });

  it("goes on after a new name, interval or number of failures", async () => {
    const s = await fallen();
    await s.edit({ name: "ready", intervalSeconds: 120, failAfter: 5 });
    await s.call(`${s.base}/services/${s.serviceId}`, "PUT", { name: "payments", environment: "staging" });
    const [open] = await s.incidents();
    expect(open).toMatchObject({ state: "down", monitor: "ready", service: "payments", environment: "staging" });
    s.up();
    await s.run(5 * MINUTE);
    await s.edit({ name: "third", intervalSeconds: 120, failAfter: 5 });
    // What ended keeps the name that it had.
    expect((await s.incidents())[0]).toMatchObject({ id: open.id, state: "ended", monitor: "ready" });
  });

  it("keeps the incident when the monitor or its service is deleted, and nothing when the app is", async () => {
    const s = await fallen();
    const other = await s.monitor(s.appId, s.serviceId, { name: "other", failAfter: 2 });
    await s.run(3 * MINUTE);
    expect(await s.list()).toMatchObject({ open: 2 });
    await s.call(`${s.base}/monitors/${s.id}`, "DELETE");
    expect((await s.list("?state=ended")).incidents).toMatchObject([
      { endReason: "deleted", monitorId: null, serviceId: s.serviceId, monitor: "health" },
    ]);
    await s.call(`${s.base}/services/${s.serviceId}`, "DELETE");
    const { open, incidents } = await s.list();
    expect(open).toBe(0);
    expect(incidents).toHaveLength(2);
    for (const x of incidents) expect(x).toMatchObject({ endReason: "deleted", monitorId: null, serviceId: null });
    expect((await s.detail(incidents[0].id)).incident.service).toBe("checkout-api");
    expect(other.id).toBeTruthy();
    expect((await s.call(s.base, "DELETE")).status).toBe(204);
    expect([s.count("service_incidents"), s.count("service_incident_events")]).toEqual([0, 0]);
  });

  it("is unknown with monitoring off, where nobody decides anything", async () => {
    const s = await fallen();
    const off = watch(await monitorServer({ db: s.db, clock: s.clock, monitors: { enabled: false } }), s);
    sleep(s, 3 * DAY);
    await off.notify();
    expect(await off.incidents()).toMatchObject([{ state: "unknown", endedAt: null }]);
  });
});

describe("people", () => {
  it("say who takes care of it, and the first one stays", async () => {
    const s = await fallen();
    const [{ id }] = (await s.incidents()) as [any];
    const path = `${s.base}/service-incidents/${id}`;
    const [reader, writer] = [await s.token(["read"]), await s.token(["read", "write"])];
    expect((await s.call(`${path}/acknowledgement`, "PUT", undefined, reader)).status).toBe(403);
    expect((await s.call(`${path}/notes`, "POST", { text: "Hi" }, reader)).status).toBe(403);
    const first = await s.call(`${path}/acknowledgement`, "PUT", undefined, writer);
    expect(first.body.incident.acknowledged).toEqual({ at: s.clock.now, by: "t-read-write" });
    sleep(s, SECOND);
    const second = await s.call(`${path}/acknowledgement`, "PUT");
    expect(second).toMatchObject({ status: 200, body: { incident: { acknowledged: { by: "t-read-write" } } } });
    const withdrawn = await s.call(`${path}/acknowledgement`, "DELETE");
    expect(withdrawn.body.incident.acknowledged).toBeNull();
    expect(withdrawn.body.timeline.map((x: any) => [x.kind, x.by])).toEqual([
      ["acknowledged", "t-read-write"],
      ["unacknowledged", expect.any(String)],
    ]);
    s.up();
    await s.run(3 * MINUTE);
    expect(await s.call(`${path}/acknowledgement`, "PUT")).toMatchObject({ status: 409 });
    const log = (await s.call("/api/audit?action=service_incident")).body.entries as any[];
    // The second one changed nothing, so it is not in the log.
    expect(log.map((x) => x.action)).toEqual(["service_incident.unacknowledge", "service_incident.acknowledge"]);
    expect(log[0]).toMatchObject({ target: id, details: { name: "health", service: "checkout-api" } });
  });

  it("write notes that nobody can overwrite, and the log does not repeat them", async () => {
    const s = await fallen();
    const [{ id }] = (await s.incidents()) as [any];
    const path = `${s.base}/service-incidents/${id}`;
    const both = await Promise.all(
      ["The database is full", "Restarted <b>it</b>"].map((text) => s.call(`${path}/notes`, "POST", { text })),
    );
    expect(both.map((x) => x.status)).toEqual([201, 201]);
    const { timeline } = await s.detail(id);
    expect(timeline.map((x: any) => x.text)).toEqual(["The database is full", "Restarted <b>it</b>"]);
    for (const text of ["", "  ", "x".repeat(501), "a\u0000b", "a\u202eb"])
      expect((await s.call(`${path}/notes`, "POST", { text })).status).toBe(400);
    expect((await s.call(`${path}/notes/${timeline[0].id}`, "DELETE")).body.timeline).toHaveLength(1);
    expect((await s.call(`${path}/notes/${timeline[0].id}`, "DELETE")).status).toBe(404);
    for (let i = 1; i < INCIDENT_LIMITS.notes; i++) await s.call(`${path}/notes`, "POST", { text: `note ${i}` });
    expect((await s.call(`${path}/notes`, "POST", { text: "one more" })).status).toBe(409);
    const log = (await s.call("/api/audit?action=service_incident")).text;
    expect(log).not.toContain("database is full");
  });

  it("cannot reach the incidents of another app", async () => {
    const s = await fallen();
    const [{ id }] = (await s.incidents()) as [any];
    const other = await s.createApplication("Other");
    const outsider = await s.token(["read", "write", "manage"], [other]);
    const paths = [`${s.base}/service-incidents`, `${s.base}/service-incidents/${id}`, `${s.base}/maintenance`];
    for (const path of paths) expect((await s.call(path, "GET", undefined, outsider)).status).toBe(404);
    for (const [path, method, body] of [
      [`service-incidents/${id}`, "GET"],
      [`service-incidents/${id}/acknowledgement`, "PUT"],
      [`service-incidents/${id}/acknowledgement`, "DELETE"],
      [`service-incidents/${id}/notes`, "POST", { text: "Hi" }],
      ["maintenance", "POST", { serviceId: s.serviceId, endsAt: s.clock.now + HOUR }],
      ["maintenance", "POST", { monitorId: s.id, endsAt: s.clock.now + HOUR }],
    ] as const)
      expect([path, (await s.call(`/api/apps/${other}/${path}`, method, body, outsider)).status]).toEqual([path, 404]);
    expect((await s.call(`/api/apps/${other}/service-incidents`, "GET", undefined, outsider)).body.open).toBe(0);
  });
});

describe("the list", () => {
  it("has every open one first and then pages of the rest, by monitor too", async () => {
    const s = await fallen();
    const insert = s.db.prepare(
      `INSERT INTO service_incidents (id, app_id, monitor_id, service, environment, monitor, target, started_at, started_exact,
         detected_at, last_failure_at, failures, reasons, in_maintenance, ended_at, end_reason)
       VALUES (?, ?, NULL, 'old', 'production', 'old', 1, ?1, 1, 1, 1, 1, '{}', 0, 2, 'recovered')`.replace("?1", "?"),
    );
    // Several at the same moment: a page must neither repeat nor skip them.
    for (let i = 0; i < 25; i++) insert.run(`old-${String(i).padStart(2, "0")}`, s.appId, 1_000 + Math.floor(i / 10));
    const first = await s.list("?limit=10");
    expect([first.open, first.incidents.length, first.incidents[0].state]).toEqual([1, 11, "down"]);
    const seen = first.incidents.slice(1).map((x: any) => x.id);
    for (let next = first.next; next;) {
      const page = await s.list(`?limit=10&before=${encodeURIComponent(next)}`);
      seen.push(...page.incidents.map((x: any) => x.id));
      next = page.next;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect((await s.list("?state=open")).incidents).toHaveLength(1);
    expect((await s.list(`?monitor=${s.id}`)).incidents).toHaveLength(1);
    expect((await s.call(`${s.base}/service-incidents?state=closed`)).status).toBe(400);
    expect((await s.list("?limit=-3&before=nonsense")).incidents.length).toBeGreaterThan(0);
  });
});
