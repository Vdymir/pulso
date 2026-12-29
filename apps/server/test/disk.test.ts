// What is refused when the disk runs out of space, in which order, and how it comes back.
import { describe, expect, it } from "bun:test";
import { createDisk, parseReserve, type Volume } from "../src/disk.ts";
import { openDb } from "../src/db.ts";
import { BOTH, logs } from "./helpers/otlp-logs.ts";
import { openWorld, request, span } from "./helpers/otlp.ts";

const MB = 1_000_000;
/** Two disks, or one, with 100 MB of reserve. */
const fake = (shared = false) => {
  const s = { elapsed: 0, free: 1_000 * MB, telemetry: 1_000 * MB, reads: 0 };
  const volume = (freeBytes: number): Volume => ({ freeBytes, totalBytes: 10_000 * MB });
  const disk = createDisk({
    // These folders do not exist, so they count as two disks. A folder and itself are one.
    database: shared ? "/" : "/nowhere/a.db",
    telemetry: shared ? "/" : "/nowhere/else/b.db",
    reserveBytes: 100 * MB,
    elapsed: () => s.elapsed,
    now: () => s.elapsed,
    read: (file) => {
      s.reads++;
      return volume(file === "/nowhere/else/b.db" ? s.telemetry : s.free);
    },
  });
  const later = (over: Partial<typeof s>) => Object.assign(s, { elapsed: s.elapsed + 5_000 }, over);
  return Object.assign(s, { disk, later });
};

it("takes the reserve in megabytes, and stops the server when it is wrong", () => {
  expect(parseReserve(undefined)).toBeNull();
  expect(parseReserve(" ")).toBeNull();
  expect(parseReserve("0")).toBe(0);
  expect(parseReserve("512")).toBe(512 * 1_048_576);
  for (const wrong of ["-1", "1.5", "many", "1e9"]) expect(() => parseReserve(wrong)).toThrow("PULSO_DISK_RESERVE_MB");
});

describe("the stages", () => {
  it("stop what matters least first, and come back only with some more room", () => {
    const s = fake(true);
    const at = (free: number) => {
      s.later({ free: free * MB });
      return [s.disk.stage(), s.disk.status().stages.apps];
    };
    expect(at(300)).toEqual(["ok", "ok"]);
    expect(at(299)).toEqual(["errors_only", "errors_only"]);
    expect(at(320)).toEqual(["errors_only", "errors_only"]);
    expect(at(199)).toEqual(["telemetry_off", "telemetry_off"]);
    expect(at(99)).toEqual(["full", "full"]);
    expect(at(105)).toEqual(["full", "full"]);
    expect(at(111)).toEqual(["telemetry_off", "telemetry_off"]);
    expect(at(331)).toEqual(["ok", "ok"]);
  });

  it("are of each disk, so a full one of the telemetry does not stop the apps", () => {
    const s = fake();
    s.later({ telemetry: 0 });
    expect([s.disk.stage(), s.disk.refuses()]).toEqual(["full", false]);
    s.later({ telemetry: 1_000 * MB, free: 0 });
    expect([s.disk.stage(), s.disk.refuses()]).toEqual(["ok", true]);
  });

  it("look at the disk every few seconds, however many requests there are", () => {
    const s = fake(true);
    for (let i = 0; i < 1_000; i++) s.disk.refuses();
    expect(s.reads).toBe(1);
    s.later({});
    s.disk.refuses();
    expect(s.reads).toBe(2);
  });

  it("wait after a write that found no room, whatever the volume says, and remember what had to wait", () => {
    const s = fake();
    s.elapsed = 1_000;
    expect(s.disk.failed(new Error("other"))).toBe(false);
    expect(s.disk.failed(Object.assign(new Error("full"), { errcode: 13 }))).toBe(true);
    expect([s.disk.refuses(), s.disk.refuses()]).toEqual([true, true]);
    expect(s.disk.status().refusing).toEqual({ since: 1_000, requests: 2 });
    s.elapsed = 16_000;
    expect(s.disk.refuses()).toBe(false);
    expect(s.disk.status()).toMatchObject({ refusing: null, lastRefused: { from: 1_000, to: 16_000, requests: 2 } });
  });

  it("keep less on a small disk, and nothing when the operator says so", () => {
    const small = { freeBytes: 0, totalBytes: 1_000 * MB };
    const of = (reserveBytes: number | null) =>
      createDisk({ database: "/", telemetry: null, reserveBytes, elapsed: () => 0, read: () => small }).status();
    expect(of(null).database!.reserveBytes).toBe(50 * MB);
    expect(of(0).stages.apps).toBe("ok");
  });
});

describe("with little room", () => {
  const world = async () => {
    const s = fake(true);
    const w = openWorld({ disk: s.disk }, openDb(":memory:"));
    const { id, publicKey } = await w.newApp();
    const { secret } = await w.newCredential(id, { signals: BOTH, logs: { minLevel: "info", text: "template" } });
    const post = (path: string, body: unknown) =>
      w.app.request(`${path}?key=${publicKey}`, { method: "POST", body: JSON.stringify(body) });
    const ingest = () => post("/v1/ingest", { events: [{ id: "e", kind: "track", name: "opened", ts: w.now }] });
    const counts = async () => (await w.api(`/api/apps/${id}/backend-telemetry`)).body;
    return { s, w, id, secret, post, ingest, counts };
  };

  it("only errors of the logs, then no telemetry, then the apps wait, and everything comes back", async () => {
    const { s, w, id, secret, post, ingest, counts } = await world();
    const both = logs([{ severity: 9 }, { severity: 17 }, { severity: 13 }]);
    const send = async () => {
      const [spans, lines, app] = [
        await w.send(secret, request([span()])),
        await w.send(secret, both, { path: "/v1/logs" }),
        await ingest(),
      ];
      return [spans.status, lines.status, lines.rejected, app.status];
    };
    expect(await send()).toEqual([200, 200, null, 200]);
    w.now += 1;
    s.later({ free: 250 * MB });
    expect(
      await w.send(
        secret,
        logs([
          { severity: 9, body: "new" },
          { severity: 17, body: "new" },
        ]),
        { path: "/v1/logs" },
      ),
    ).toMatchObject({
      status: 200,
      rejected: 1,
      message: expect.stringContaining("disk_full"),
    });
    expect((await w.send(secret, request([span()]))).status).toBe(200);
    s.later({ free: 150 * MB });
    expect(await send()).toEqual([503, 503, null, 200]);
    s.later({ free: 50 * MB });
    const waits = await ingest();
    expect(waits.status).toBe(503);
    expect(Number(waits.headers.get("retry-after"))).toBeGreaterThanOrEqual(60);
    expect(waits.headers.get("access-control-expose-headers")).toBe("Retry-After");
    for (const [path, body] of [
      ["/v1/feedback", { message: "hello" }],
      ["/v1/surveys/responses", {}],
      [`/v1/integrations/revenuecat/${id}`, {}],
    ] as const)
      expect([path, (await post(path, body)).status]).toEqual([path, 503]);
    // An app must not change its behavior because its analytics wait.
    expect((await post("/v1/flags", {})).status).toBe(200);
    expect((await post("/v1/surveys", { context: {} })).status).not.toBe(503);
    expect((await w.api("/api/apps")).status).toBe(200);
    s.later({ free: 1_000 * MB });
    expect(await ingest().then((r) => r.status)).toBe(200);
    const { week, logs: ofLogs } = await counts();
    expect(week.refused).toEqual({ disk_full: 1 });
    expect(ofLogs.week).toMatchObject({ refused: { disk_full: 1 }, rejected: { disk_full: 1 } });
  });

  it("answers the same when a write is what finds it full, and stores nothing twice", async () => {
    const { s, w, ingest, post } = await world();
    const pages = Number(Object.values(w.db.prepare("PRAGMA page_count").get()!)[0]);
    w.db.exec(`PRAGMA max_page_count = ${pages}`);
    const big = Array.from({ length: 200 }, (_, i) => ({
      id: `b${i}`,
      kind: "track",
      name: `n${i}`,
      ts: w.now,
      props: { x: "y".repeat(200) },
    }));
    const send = () => post("/v1/ingest", { events: big });
    expect((await send()).status).toBe(503);
    expect(w.db.prepare("SELECT COUNT(*) n FROM events").get()).toEqual({ n: 0 });
    expect(w.db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    // It does not try again at once.
    expect((await ingest()).status).toBe(503);
    w.db.exec("PRAGMA max_page_count = 1000000");
    s.later({ elapsed: s.elapsed + 20_000 });
    expect(await (await send()).json()).toEqual({ accepted: 200, rejected: 0 });
    expect(w.db.prepare("SELECT COUNT(*) n FROM events").get()).toEqual({ n: 200 });
  });
});
