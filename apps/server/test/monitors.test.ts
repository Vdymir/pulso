// Services and monitors through the API: what can be saved, by whom, and what never comes back.
import { describe, expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import { createBackup, restoreBackup } from "../src/backup.ts";
import { shortId } from "../src/util.ts";
import { MINUTE, monitorServer, URL_OK } from "./helpers/monitors.ts";

const setup = async (options: Parameters<typeof monitorServer>[0] = {}) => {
  const s = await monitorServer(options);
  const appId = await s.createApplication("Shop");
  const serviceId = await s.service(appId);
  const base = `/api/apps/${appId}`;
  return { ...s, appId, serviceId, base };
};
const token = async (s: Awaited<ReturnType<typeof setup>>, scopes: string[], appIds: string[] | null) =>
  (await s.call("/api/access/tokens", "POST", { name: scopes.join(), scopes, appIds })).body.secret as string;

describe("services and monitors", () => {
  it("start empty, and are listed by environment and name with defaults", async () => {
    const s = await monitorServer();
    const appId = await s.createApplication("Shop");
    const base = `/api/apps/${appId}`;
    expect((await s.call(`${base}/services`)).body).toEqual({
      monitoring: { enabled: true, limits: { services: 50, monitors: 50, minIntervalSeconds: 60, maxTimeoutMs: 30_000 } },
      services: [],
    });
    const staging = await s.service(appId, "api", "staging");
    const production = await s.service(appId, " api ", "production");
    const created = await s.monitor(appId, production);
    expect(created).toMatchObject({
      name: "health",
      url: URL_OK,
      method: "GET",
      intervalSeconds: 60,
      timeoutMs: 10_000,
      expectedStatus: ["200-299"],
      expectedText: null,
      maxRedirects: 0,
      failAfter: 3,
      recoverAfter: 2,
      paused: false,
      state: "unknown",
      unknownReason: "never_checked",
      lastResult: null,
    });
    const { services } = (await s.call(`${base}/services`)).body;
    expect(services.map((x: any) => [x.id, x.name, x.environment, x.monitors.length])).toEqual([
      [production, "api", "production", 1],
      [staging, "api", "staging", 0],
    ]);
  });

  it("refuse names that are taken, and rename without losing monitors", async () => {
    const s = await setup();
    await s.monitor(s.appId, s.serviceId);
    expect((await s.call(`${s.base}/services`, "POST", { name: "api", environment: "production" })).status).toBe(409);
    const other = await s.service(s.appId, "worker");
    expect((await s.call(`${s.base}/services/${other}`, "PUT", { name: "api", environment: "production" })).status).toBe(409);
    expect(
      (await s.call(`${s.base}/services/${s.serviceId}`, "PUT", { name: "gateway", environment: "production" })).status,
    ).toBe(200);
    expect((await s.call(`${s.base}/services`)).body.services.map((x: any) => [x.name, x.monitors.length])).toEqual([
      ["gateway", 1],
      ["worker", 0],
    ]);
    const path = `${s.base}/services/${s.serviceId}/monitors`;
    expect((await s.call(path, "POST", { name: "health", url: URL_OK })).status).toBe(409);
  });

  it("refuse settings that are not valid, and destinations that are closed, without asking the network", async () => {
    const s = await setup();
    const path = `${s.base}/services/${s.serviceId}/monitors`;
    for (const bad of [
      { url: "ftp://api.example.invalid/" },
      { url: "https://user:hunter2@api.example.invalid/" },
      { url: "https://api.example.invalid/?token=hunter2" },
      { url: "https://api.example.invalid/#hunter2" },
      { url: `https://api.example.invalid/${"a".repeat(500)}` },
      { url: "http://127.0.0.1/" },
      { url: "http://2130706433/" },
      { url: "http://[::ffff:169.254.169.254]/" },
      { url: "http://api.example.invalid:22/" },
      { method: "POST" },
      { method: "HEAD", expectedText: "ok" },
      { headers: { authorization: "hunter2" } },
      { intervalSeconds: 59 },
      { timeoutMs: 30_001 },
      { maxRedirects: 4 },
      { failAfter: 1 },
      { expectedStatus: [] },
      { expectedStatus: ["299-200"] },
      { expectedStatus: ["2.."] },
    ]) {
      const refused = await s.call(path, "POST", { name: "x", url: URL_OK, ...bad });
      expect([bad, refused.status]).toEqual([bad, 400]);
      expect(refused.text).not.toContain("hunter2");
    }
    expect(s.network.sent).toEqual([]);
    expect((await s.call("/api/audit?action=monitor")).body.entries).toEqual([]);
  });

  it("have limits per app and for the whole server", async () => {
    const s = await setup();
    const path = `${s.base}/services/${s.serviceId}/monitors`;
    for (let i = 0; i < 50; i++) expect((await s.call(path, "POST", { name: `m${i}`, url: URL_OK })).status).toBe(201);
    expect((await s.call(path, "POST", { name: "more", url: URL_OK })).status).toBe(409);
    // 50 of the 300 requests per minute are taken. With redirects, one app can plan the other 200, and nobody the rest.
    const second = await s.createApplication("Second");
    const secondService = await s.service(second);
    const add = (name: string, more = {}) =>
      s.call(`/api/apps/${second}/services/${secondService}/monitors`, "POST", { name, url: URL_OK, maxRedirects: 3, ...more });
    for (let i = 0; i < 50; i++) expect((await add(`m${i}`)).status).toBe(201);
    const third = await s.createApplication("Third");
    const thirdService = await s.service(third);
    const last = (name: string, more = {}) =>
      s.call(`/api/apps/${third}/services/${thirdService}/monitors`, "POST", { name, url: URL_OK, maxRedirects: 3, ...more });
    for (let i = 0; i < 12; i++) expect((await last(`m${i}`)).status).toBe(201);
    expect((await last("full")).status).toBe(409);
    const paused = await last("paused", { paused: true });
    expect(paused.status).toBe(201);
    // Resuming it would go over the limit too.
    const resume = { name: "paused", url: URL_OK, maxRedirects: 3 };
    expect((await s.call(`/api/apps/${third}/monitors/${paused.body.id}`, "PUT", resume)).status).toBe(409);
    for (let i = 1; i < 50; i++) await s.service(s.appId, `s${i}`);
    expect((await s.call(`${s.base}/services`, "POST", { name: "s50", environment: "production" })).status).toBe(409);
  });
});

describe("access", () => {
  it("lets readers look, and only who manages the app change or check", async () => {
    const s = await setup();
    const { id } = await s.monitor(s.appId, s.serviceId);
    const settings = { name: "health", url: URL_OK, paused: true };
    const writes: [string, string, unknown?][] = [
      [`${s.base}/services`, "POST", { name: "x", environment: "production" }],
      [`${s.base}/services/${s.serviceId}`, "PUT", { name: "x", environment: "production" }],
      [`${s.base}/services/${s.serviceId}/monitors`, "POST", settings],
      [`${s.base}/monitors/${id}`, "PUT", settings],
      [`${s.base}/monitors/${id}/check`, "POST"],
      [`${s.base}/monitors/${id}`, "DELETE"],
      [`${s.base}/services/${s.serviceId}`, "DELETE"],
    ];
    const editor = await token(s, ["read", "write"], [s.appId]);
    expect((await s.call(`${s.base}/services`, "GET", undefined, editor)).status).toBe(200);
    expect((await s.call(`${s.base}/monitors/${id}`, "GET", undefined, editor)).status).toBe(200);
    for (const [path, method, body] of writes) expect((await s.call(path, method, body, editor)).status).toBe(403);
    expect(s.network.sent).toEqual([]);

    // Somebody who manages another app does not learn that these exist, not even through their own app.
    const other = await s.createApplication("Other");
    const outsider = await token(s, ["read", "manage"], [other]);
    for (const [path, method, body] of writes) expect((await s.call(path, method, body, outsider)).status).toBe(404);
    for (const [path, method, body] of writes.slice(1))
      expect((await s.call(path.replace(s.appId, other), method, body, outsider)).status).toBe(404);
    expect((await s.call(`/api/apps/${other}/monitors/${id}`, "GET", undefined, outsider)).status).toBe(404);
    expect((await s.call(`${s.base}/services`)).body.services[0].monitors).toHaveLength(1);
  });

  it("records who changed what and where Pulso connects, without the URL", async () => {
    const s = await setup();
    const url = "https://api.example.invalid/hunter2/health";
    const { id } = await s.monitor(s.appId, s.serviceId, { url });
    const change = { name: "health", url, intervalSeconds: 120 };
    await s.call(`${s.base}/monitors/${id}`, "PUT", change);
    await s.call(`${s.base}/monitors/${id}`, "PUT", change);
    await s.call(`${s.base}/monitors/${id}/check`, "POST");
    await s.call(`${s.base}/monitors/${id}`, "DELETE");
    await s.call(`${s.base}/services/${s.serviceId}`, "DELETE");
    const { body, text } = await s.call(`/api/audit?appId=${s.appId}`);
    const details = { name: "health", host: "api.example.invalid", intervalSeconds: 120, paused: false };
    expect(body.entries.slice(0, 6).map((e: any) => [e.action, e.target, e.details])).toEqual([
      ["service.delete", s.serviceId, { name: "api", environment: "production" }],
      ["monitor.delete", id, details],
      ["monitor.check", id, details],
      ["monitor.update", id, { ...details, changed: ["intervalSeconds"] }],
      ["monitor.create", id, { ...details, intervalSeconds: 60 }],
      ["service.create", s.serviceId, { name: "api", environment: "production" }],
    ]);
    expect(text).not.toContain("hunter2");
  });
});

describe("storage", () => {
  it("goes away with the monitor, the service and the app", async () => {
    const s = await setup();
    const count = (table: string) => (s.db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
    const { id } = await s.monitor(s.appId, s.serviceId);
    await s.monitor(s.appId, s.serviceId, { name: "second" });
    await s.pass(2 * MINUTE);
    expect(count("monitor_results")).toBeGreaterThan(2);
    await s.call(`${s.base}/monitors/${id}`, "DELETE");
    expect(count("monitors")).toBe(1);
    expect((await s.call(`/api/apps/${s.appId}`, "DELETE")).status).toBe(204);
    for (const table of ["services", "monitors", "monitor_results"]) expect([table, count(table)]).toEqual([table, 0]);
  });

  it("is added to a database of an earlier version, and opening it again keeps what is there", async () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/pulso-monitors-${shortId()}.db`;
    const old = openDb(path);
    old.exec("PRAGMA foreign_keys = OFF; DROP TABLE monitor_results; DROP TABLE monitors; DROP TABLE services;");
    old.close();
    try {
      const s = await setup({ db: openDb(path) });
      const { id } = await s.monitor(s.appId, s.serviceId);
      await s.pass(2 * MINUTE);
      s.db.close();
      const again = await monitorServer({ db: openDb(path), clock: s.clock });
      expect((await again.show(s.appId, id)).monitor.state).toBe("up");
      again.db.close();
      // A backup has them. What it says is old by the time it is restored, and is shown as such.
      const copy = createBackup(path, `${path}-backups`, s.clock.now);
      restoreBackup(copy.path, `${path}-restored`);
      s.clock.now += 60 * MINUTE;
      const restored = await monitorServer({ db: openDb(`${path}-restored`), clock: s.clock });
      expect((await restored.show(s.appId, id)).monitor).toMatchObject({ state: "unknown", unknownReason: "stale" });
      restored.db.close();
    } finally {
      await Bun.$`rm -rf ${["", "-wal", "-shm", "-backups", "-restored"].map((suffix) => path + suffix)}`.quiet();
    }
  });
});
