// Maintenance windows: checks and incidents go on, and people hear of it only if something still fails at the end.
import { expect, it } from "bun:test";
import { watchedService } from "./helpers/incidents.ts";
import { MINUTE, SECOND } from "./helpers/monitors.ts";

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const setup = async () => {
  const s = await watchedService();
  await s.rule();
  return s;
};

it("keeps quiet while it lasts, and tells what still fails when it ends", async () => {
  const s = await setup();
  const { body: window } = await s.maintain({ endsAt: s.clock.now + 30 * MINUTE });
  expect(window).toMatchObject({ state: "active", startsAt: s.clock.now, service: { name: "checkout-api" }, monitor: null });
  s.down();
  await s.run(29 * MINUTE);
  expect(s.told()).toEqual([]);
  const [open] = await s.incidents();
  expect(open).toMatchObject({ state: "down", inMaintenance: true });
  expect((await s.show(s.appId, s.id)).monitor.maintenanceUntil).toBe(window.endsAt);
  await s.run(3 * MINUTE);
  expect(s.told()).toEqual(["service_down"]);
  expect((await s.detail(open.id)).maintenance.map((x: any) => x.id)).toEqual([window.id]);
});

it("does not tell a failure from before its end when the first check after it goes well", async () => {
  const s = await setup();
  await s.maintain({ endsAt: s.clock.now + 30 * MINUTE + 10 * SECOND });
  s.down();
  await s.run(30 * MINUTE + 5 * SECOND);
  s.up();
  await s.run(10 * MINUTE);
  expect(s.told()).toEqual([]);
  expect(await s.incidents()).toMatchObject([{ state: "ended", endReason: "recovered", inMaintenance: true }]);
});

it("still tells the recovery of what was told before it", async () => {
  const s = await setup();
  s.down();
  await s.run(4 * MINUTE);
  await s.maintain({ serviceId: null, monitorId: s.id, endsAt: s.clock.now + HOUR });
  s.up();
  await s.run(4 * MINUTE);
  expect(s.told()).toEqual(["service_down", "service_recovered"]);
});

it("does not change the availability", async () => {
  const s = await setup();
  const totals = async () => (await s.call(`${s.base}/monitors/${s.id}/history?days=1`)).body.totals;
  s.down();
  await s.run(10 * MINUTE);
  const before = await totals();
  await s.maintain({ endsAt: s.clock.now + HOUR });
  expect(await totals()).toEqual(before);
  await s.run(10 * MINUTE);
  expect((await totals()).downMs).toBe(before.downMs + 10 * MINUTE);
});

it("refuses times and targets that make no sense", async () => {
  const s = await setup();
  const at = s.clock.now;
  const wrong = [
    { endsAt: at },
    { endsAt: at + 15 * DAY },
    { startsAt: at - HOUR, endsAt: at + HOUR },
    { startsAt: at + 400 * DAY, endsAt: at + 401 * DAY },
    { monitorId: s.id, endsAt: at + HOUR },
    { serviceId: null, endsAt: at + HOUR },
    { endsAt: at + HOUR, note: "a\u202eb" },
    { endsAt: at + HOUR, notify: false },
  ];
  for (const body of wrong) expect([body, (await s.maintain(body)).status]).toEqual([body, 400]);
  expect((await s.maintain({ serviceId: "nobody", endsAt: at + HOUR })).status).toBe(404);
});

it("keeps what already passed, and notices who changed it meanwhile", async () => {
  const s = await setup();
  const at = s.clock.now;
  const { body: planned } = await s.maintain({ startsAt: at + HOUR, endsAt: at + 2 * HOUR, note: "New database" });
  expect(planned).toMatchObject({ state: "planned", revision: 1 });
  const path = `${s.base}/maintenance/${planned.id}`;
  const change = { startsAt: at + HOUR, endsAt: at + 3 * HOUR, note: null, revision: 1 };
  expect((await s.call(path, "PUT", change)).body).toMatchObject({ endsAt: at + 3 * HOUR, revision: 2 });
  expect((await s.call(path, "PUT", change)).status).toBe(409);
  s.clock.now += 90 * MINUTE;
  expect((await s.call(path, "PUT", { ...change, startsAt: at + 2 * HOUR, revision: 2 })).status).toBe(400);
  const ended = await s.call(path, "DELETE");
  expect(ended).toMatchObject({ status: 200, body: { state: "ended", endsAt: s.clock.now } });
  expect((await s.call(path, "DELETE")).status).toBe(409);
  expect((await s.call(path, "PUT", { ...change, revision: 3 })).status).toBe(409);
  const next = (await s.maintain({ startsAt: s.clock.now + HOUR, endsAt: s.clock.now + 2 * HOUR })).body;
  expect((await s.call(`${s.base}/maintenance/${next.id}`, "DELETE")).status).toBe(204);
  expect((await s.call(`${s.base}/maintenance`)).body.windows.map((x: any) => x.id)).toEqual([planned.id]);
  const log = (await s.call("/api/audit?action=maintenance")).body.entries.map((x: any) => x.action);
  expect(log).toEqual(["maintenance.end", "maintenance.create", "maintenance.end", "maintenance.update", "maintenance.create"]);
});

it("takes the permission to manage, and has a limit by app", async () => {
  const s = await setup();
  const endsAt = s.clock.now + HOUR;
  const writer = await s.token(["read", "write"]);
  expect((await s.call(`${s.base}/maintenance`, "POST", { serviceId: s.serviceId, endsAt }, writer)).status).toBe(403);
  for (let i = 0; i < 100; i++) expect((await s.maintain({ endsAt })).status).toBe(201);
  expect((await s.maintain({ endsAt })).status).toBe(409);
  // They go with what they were about.
  await s.call(`${s.base}/services/${s.serviceId}`, "DELETE");
  expect(s.count("maintenance_windows")).toBe(0);
});
