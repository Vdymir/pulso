// What the system page says of the storage, and the limits of what anybody with a public key can make grow.
import { afterEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests need real files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { createDisk } from "../src/disk.ts";
import { openDb } from "../src/db.ts";
import { MAX_SDKS, OTHERS, sdkHealth } from "../src/health.ts";
import { MAX_PLATFORMS } from "../src/release-health.ts";
import { daysLeft, paceOf } from "../src/storage-growth.ts";
import type { StorageShare } from "../src/storage-report.ts";
import type { StorageStatus } from "../src/storage.ts";
import { DAY, nowMillis } from "../src/util.ts";
import { BOTH, logs } from "./helpers/otlp-logs.ts";
import { openWorld, request, span, START } from "./helpers/otlp.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const world = (free = { bytes: 100e9 }) => {
  const dir = mkdtempSync(join(tmpdir(), "pulso-storage-"));
  dirs.push(dir);
  const [database, telemetry] = [join(dir, "pulso.db"), join(dir, "t.db")];
  let elapsed = 0;
  const disk = createDisk({
    database,
    telemetry,
    reserveBytes: 1e9,
    elapsed: () => (elapsed += 10_000),
    read: () => ({ freeBytes: free.bytes, totalBytes: 500e9 }),
  });
  return openWorld({ telemetry: { path: telemetry }, disk }, openDb(database));
};
type System = { storage: StorageStatus; checks: { id: string; level: string; data?: object }[] };

describe("the pace", () => {
  const days = (...bytes: (number | null)[]) => bytes.map((b, i) => ({ day: i * DAY, bytes: b }));
  const at = (n: number) => n * DAY;

  it("needs three days, and goes from the slowest to the fastest reading", () => {
    expect(paceOf([], 0)).toBeNull();
    expect(paceOf(days(1, 2, 3), at(3))).toBeNull();
    expect(paceOf(days(100, 200, 300, 400), at(4))).toEqual({ low: 100, high: 100 });
    // A quiet week and then three busy days.
    expect(paceOf(days(0, 0, 0, 0, 100, 200, 300), at(7))).toEqual({ low: 50, high: 100 });
    expect(paceOf(days(100, null, null, 400), at(4))).toEqual({ low: 100, high: 100 });
    expect(paceOf(days(400, 300, 200, 100), at(4))).toEqual({ low: -100, high: -100 });
  });
  it("forgets what is more than two weeks old", () => {
    const long = days(...Array.from({ length: 30 }, (_, i) => (i < 15 ? i * 1_000 : 15_000 + i)));
    expect(paceOf(long, at(30))).toEqual({ low: 1, high: 1 });
  });
  it("says how many days are left, with its uncertainty, and nothing when it does not grow", () => {
    expect(daysLeft(1_000, { low: 50, high: 100 })).toEqual({ atLeast: 10, atMost: 20 });
    expect(daysLeft(1_000, { low: -5, high: 100 })).toEqual({ atLeast: 10, atMost: null });
    expect(daysLeft(-1, { low: 1, high: 1 })).toEqual({ atLeast: 0, atMost: 0 });
    expect(daysLeft(1_000, { low: -5, high: 0 })).toBeNull();
    expect(daysLeft(1_000, null)).toBeNull();
  });
});

describe("GET /api/system", () => {
  it("says what each file has, what is left and what is refused, without a path", async () => {
    const free = { bytes: 100e9 };
    const w = world(free);
    const system = async (): Promise<System> => {
      const { body } = await w.api("/api/system");
      expect(JSON.stringify(body)).not.toContain("pulso-storage-");
      return body;
    };
    const level = async (id: string) => (await system()).checks.find((c) => c.id === id)?.level;
    const { storage } = await system();
    expect(storage).toMatchObject({
      telemetry: { problem: null, moving: null, lostAt: null, sizeBytes: expect.any(Number) },
      disk: { shared: true, stages: { apps: "ok", telemetry: "ok" }, refusing: null, database: { reserveBytes: 1e9 } },
      growth: { database: null, telemetry: null },
      daysLeft: { database: null, telemetry: null },
      days: [],
      pendingErasures: 0,
    });
    expect(storage.database.usedBytes).toBeGreaterThan(0);

    const day = Math.floor(w.now / DAY);
    for (const [ago, bytes] of [
      [4, 0],
      [3, 1e9],
      [2, 2e9],
      [1, 3e9],
      [0, 4e9],
    ] as const)
      w.db.prepare("INSERT INTO storage_days VALUES (?, ?, ?)").run(day - ago, bytes, bytes);
    // 99 GB until the reserve, and both files grow 1 GB a day in the same disk.
    expect((await system()).storage.daysLeft.database!.atLeast).toBe(49);
    expect(await level("disk_days")).toBe("ok");
    free.bytes = 20e9;
    expect(await level("disk_days")).toBe("warn");
    free.bytes = 2.5e9;
    expect([await level("disk_days"), await level("disk_reserve")]).toEqual(["risk", "warn"]);
    expect((await w.api("/health?background=1")).body.disk).toBe("low");
    free.bytes = 0;
    expect(await level("disk_reserve")).toBe("risk");
    expect((await w.api("/health?background=1")).body.disk).toBe("full");
    expect((await w.api("/health")).body).toEqual({ ok: true });
    const { checks } = (await w.api("/api/security")).body as System;
    expect(checks.find((c) => c.id === "disk_reserve")).toMatchObject({ level: "risk", data: { apps: "full" } });
    w.db.close();
  });

  it("writes down one reading for each day", async () => {
    const w = world();
    w.app.noteStorage();
    w.app.noteStorage();
    w.now += DAY;
    w.app.noteStorage();
    const { storage } = (await w.api("/api/system")).body as System;
    expect(storage.days).toHaveLength(2);
    expect(storage.days[0]).toEqual({
      day: Math.floor(START / DAY) * DAY,
      databaseBytes: expect.any(Number),
      telemetryBytes: expect.any(Number),
    });
    w.db.close();
  });
});

it("shares out the space by kind of data and by app, only for admins", async () => {
  const w = world();
  const [shop, mail] = [await w.newApp("Shop"), await w.newApp("Mail")];
  const fill = (id: string, rows: number, props: string) =>
    w.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows})
         INSERT INTO events (id, app_id, kind, name, ts, received_at, props) SELECT ?1 || i, ?1, 'track', 'open', 1, 1, ?2 FROM n`,
      )
      .run(id, props);
  fill(shop.id, 3_000, "x".repeat(300));
  fill(mail.id, 1_000, "x".repeat(300));
  w.db.prepare("INSERT INTO source_maps VALUES (?, '1', 'web', 'a.js', ?)").run(mail.id, "x".repeat(5_000_000));
  const { secret } = await w.newCredential(shop.id, { signals: BOTH });
  await w.send(secret, request(Array.from({ length: 50 }, () => span())));
  await w.send(secret, logs([{}]), { path: "/v1/logs" });

  const { body } = await w.api("/api/system/storage");
  const { database, telemetry } = body as { database: StorageShare[]; telemetry: StorageShare[] };
  expect(database.slice(0, 2).map((k) => k.kind)).toEqual(["debug_files", "events"]);
  const files = database[0]!;
  expect(files.bytes).toBeGreaterThan(4.5e6);
  expect(files.bytes).toBeLessThan(6.5e6);
  const events = database[1]!;
  expect(events).toMatchObject({
    rows: 4_000,
    apps: [
      { name: "Shop", rows: 3_000 },
      { name: "Mail", rows: 1_000 },
    ],
  });
  expect(events.apps[0]!.bytes / events.apps[1]!.bytes).toBeCloseTo(3, 1);
  const used = ((await w.api("/api/system")).body as System).storage.database.usedBytes;
  expect(Math.abs(database.reduce((sum, k) => sum + k.bytes, 0) - used)).toBeLessThan(used / 100);
  expect(telemetry.map((k) => [k.kind, k.rows, k.apps[0]!.name])).toEqual([
    ["spans", 50, "Shop"],
    ["logs", 1, "Shop"],
  ]);
  const token = (await w.api("/api/access/tokens", { body: { name: "t", scopes: ["read"] } })).body.secret;
  expect((await w.api("/api/system/storage", { bearer: token })).status).toBe(403);
  w.db.close();
});

describe("a flood with a public key", () => {
  it("leaves a limited number of SDKs, and counts the rest together", async () => {
    const w = world();
    const { id } = await w.newApp();
    const health = sdkHealth(w.db);
    const send = (version: string, platform = "ios") =>
      health.record(
        id,
        { sdk: { name: "pulso-js", version, language: "js", protocol: 1 } },
        [{ ctx: { platform } }],
        2,
        1,
        performance.now(),
        0,
      );
    for (let i = 0; i < MAX_SDKS + 30; i++) send(`1.0.${i}`);
    send("1.0.3");
    const rows = () => w.db.prepare("SELECT * FROM sdk_health").all() as { name: string; version: string; accepted: number }[];
    expect(rows()).toHaveLength(MAX_SDKS + 1);
    expect(rows().find((r) => r.name === OTHERS)).toMatchObject({ accepted: 60, rejected: 30, batches: 30 });
    expect(rows().find((r) => r.version === "1.0.3")).toMatchObject({ accepted: 4 });
    // One that nobody has used for a month makes room for a new one, and its counts stay.
    w.db.exec("UPDATE sdk_health SET last_seen = 0 WHERE version = '1.0.3'");
    send("2.0.0");
    expect(rows().some((r) => r.version === "2.0.0")).toBe(true);
    expect(rows().some((r) => r.version === "1.0.3")).toBe(false);
    expect(rows().find((r) => r.name === OTHERS)).toMatchObject({ accepted: 64, rejected: 32 });
    expect(rows()).toHaveLength(MAX_SDKS + 1);
    w.db.close();
  });

  it("does not make the reports of the releases grow with the platforms that it invents", async () => {
    const w = world();
    const { id } = await w.newApp();
    const add = w.db.prepare(
      "INSERT INTO sessions (app_id, id, user_key, platform, app_version, started_at, last_seen, events) VALUES (?, ?, ?, ?, '1.0', ?, ?, 1)",
    );
    const session = (n: number, platform: string) => add.run(id, `s${n}`, `u${n}`, platform, nowMillis() - 1_000, nowMillis());
    const [health, options] = [`/api/apps/${id}/release-health?days=7`, `/api/apps/${id}/release-comparison/options?days=7`];
    for (let i = 0; i < 5; i++) session(i, "zz-real");
    for (const path of [health, options]) expect((await w.api(path)).body).not.toHaveProperty("omittedPlatforms");
    for (let i = 5; i < 5 + MAX_PLATFORMS + 9; i++) session(i, `p${i}`);
    for (const path of [health, options]) {
      const { platforms, omittedPlatforms } = (await w.api(path)).body as {
        platforms: { platform: string }[];
        omittedPlatforms: number;
      };
      expect([platforms.length, omittedPlatforms]).toEqual([MAX_PLATFORMS, 10]);
      expect(platforms.map((p) => p.platform)).toContain("zz-real");
    }
    w.db.close();
  });
});
