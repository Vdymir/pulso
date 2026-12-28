import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { createIngestLimits, parseIngestLimit } from "../src/ingest-limits.ts";

const ADMIN = "adm_test_token_with_more_than_32_characters";
const MINUTE = 60_000;
const T0 = Date.UTC(2026, 11, 21, 16);

let db: DB;
let clock: number;
let app: ReturnType<typeof createApp>;
let id: string;
let key: string;

const build = (ingestLimit: number | null = null) =>
  createApp(db, { adminToken: ADMIN, publicUrl: "https://example.invalid", now: () => clock, ingestLimit });
const admin = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
};
const limit = (eventsPerMinute: unknown, appId = id) =>
  admin(`/api/apps/${appId}/limits`, { method: "PUT", body: { eventsPerMinute } });
let n = 0;
const send = (count: number, publicKey = key) =>
  app.request(`/v1/ingest?key=${publicKey}`, {
    method: "POST",
    body: JSON.stringify({
      events: Array.from({ length: count }, () => ({ id: `e${++n}`, ts: clock, kind: "track", name: "tap", anonymousId: "a" })),
    }),
  });
/** Sends full batches until the app is refused, and returns how many events got in. The largest limit here allows 6,000. */
const fill = async () => {
  for (let sent = 0; sent < 10_000; sent += 200) if ((await send(200)).status === 429) return sent;
  return Number.POSITIVE_INFINITY;
};
const stored = () => Number((db.prepare("SELECT COUNT(*) n FROM events").get() as { n: number }).n);

beforeEach(async () => {
  db = openDb(":memory:");
  clock = T0;
  app = build();
  ({
    body: { id, publicKey: key },
  } = await admin("/api/apps", { method: "POST", body: { name: "A" } }));
});

describe("PULSO_INGEST_LIMIT", () => {
  it("is off by default and rejects values it cannot honor", () => {
    for (const off of [undefined, "", " ", "0"]) expect(parseIngestLimit(off)).toBeNull();
    expect(parseIngestLimit("6000")).toBe(6000);
    for (const bad of ["-1", "59", "1.5", "many", "99999999"]) expect(() => parseIngestLimit(bad)).toThrow("PULSO_INGEST_LIMIT");
  });

  it("applies to apps without their own limit, which can raise or remove it", async () => {
    app = build(120);
    expect(await fill()).toBe(1200);
    expect((await admin(`/api/apps/${id}/limits`)).body).toMatchObject({
      eventsPerMinute: null,
      serverDefault: 120,
      effective: 120,
    });
    await limit(0);
    expect(await fill()).toBe(Number.POSITIVE_INFINITY);
    await limit(300);
    expect(await fill()).toBe(3000);
    await limit(null);
    expect(await fill()).toBe(1200);
  });
});

describe("ingest", () => {
  it("has no limit unless someone sets one", async () => {
    expect(await fill()).toBe(Number.POSITIVE_INFINITY);
  });

  it("lets an offline burst in, then refuses with a wait the client can use", async () => {
    await limit(600);
    expect(await fill()).toBe(6000);
    expect(stored()).toBe(6000);
    const refused = await send(1);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate limit exceeded" });
    // Browsers hide the header from cross-origin code unless it is exposed.
    expect(refused.headers.get("access-control-expose-headers")).toBe("Retry-After");
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    const wait = Number(refused.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(20);
    expect(wait).toBeLessThanOrEqual(50);
    clock += wait * 1000;
    expect((await send(200)).status).toBe(200);
  });

  it("holds the average rate over time", async () => {
    await limit(600);
    await fill();
    const before = stored();
    for (let i = 0; i < 60; i++) {
      clock += MINUTE / 6;
      while ((await send(50)).status === 200);
    }
    const perMinute = (stored() - before) / 10;
    expect(perMinute).toBeGreaterThan(590);
    expect(perMinute).toBeLessThan(620);
  });

  it("limits each app on its own", async () => {
    const other = (await admin("/api/apps", { method: "POST", body: { name: "B" } })).body;
    await limit(60);
    await limit(60, other.id);
    await fill();
    expect((await send(1)).status).toBe(429);
    expect((await send(1, other.publicKey)).status).toBe(200);
    expect((await send(1, "pk_wrong")).status).toBe(401);
  });

  it("counts invalid batches, feedback and survey outcomes, but keeps flags and surveys working", async () => {
    await limit(60);
    const post = (path: string, body: string) => app.request(`/v1/${path}?key=${key}`, { method: "POST", body });
    // 1 MB of screenshot counts as 51 events: 20 of them use up a burst of 1000.
    const feedback = (i: number) =>
      post(
        "feedback",
        JSON.stringify({
          id: `feedback-${i}`,
          kind: "bug",
          message: "hi",
          screenshot: `data:image/png;base64,${"A".repeat(1_000_000)}`,
        }),
      );
    for (let i = 0; i < 20; i++) expect((await feedback(i)).status).toBe(200);
    expect((await feedback(21)).status).toBe(429);
    expect((await post("ingest", "{}")).status).toBe(429);
    expect((await post("surveys/responses", "{}")).status).toBe(429);
    expect((await post("flags", "{}")).status).toBe(200);
    expect((await post("surveys", JSON.stringify({ platform: "ios" }))).status).toBe(200);

    await limit(60);
    for (let i = 0; i < 1000; i++) await post("ingest", "nonsense");
    expect((await send(1)).status).toBe(429);
  });

  it("caps the wait and survives a clock that goes back", () => {
    let at = T0;
    const limits = createIngestLimits(db, { serverDefault: 60, now: () => at, random: () => 1 });
    limits.charge(id, 1500);
    const wait = limits.retryAfter(id);
    at -= 10 * MINUTE;
    expect(limits.retryAfter(id)).toBe(wait);
    limits.charge(id, 100_000);
    expect(limits.retryAfter(id)).toBe(3600);
  });
});

describe("settings", () => {
  it("validates, audits and restricts changes", async () => {
    for (const bad of [-1, 59, 1.5, "600", undefined]) expect((await limit(bad)).status).toBe(400);
    expect((await limit(600)).body).toMatchObject({ eventsPerMinute: 600, serverDefault: null, effective: 600, burst: 6000 });
    const { body } = await admin("/api/audit");
    expect(body.entries[0]).toMatchObject({ action: "app.limits", appId: id, details: { eventsPerMinute: 600 } });
    const { body: created } = await admin("/api/access/tokens", {
      method: "POST",
      body: { name: "reader", scopes: ["read"], expiresInDays: 30 },
    });
    const res = await app.request(`/api/apps/${id}/limits`, {
      method: "PUT",
      headers: { authorization: `Bearer ${created.secret}` },
      body: JSON.stringify({ eventsPerMinute: 0 }),
    });
    expect(res.status).toBe(403);
  });

  it("reports rejections without writing each one, and warns in the Security Center", async () => {
    const check = async (name: string) => (await admin("/api/security")).body.checks.find((c: any) => c.id === name);
    expect(await check("ingest_unlimited")).toMatchObject({ level: "info", apps: [{ id, name: "A" }] });
    await limit(60);
    expect(await check("ingest_unlimited")).toMatchObject({ level: "ok" });
    expect(await check("ingest_throttled")).toMatchObject({ level: "ok" });
    await fill();
    for (let i = 0; i < 9; i++) await send(1);
    const row = db.prepare("SELECT throttled FROM ingest_limits").get() as { throttled: number };
    expect(row.throttled).toBe(1);
    expect((await admin(`/api/apps/${id}/limits`)).body).toMatchObject({ throttled: 10, lastThrottledAt: T0 });
    expect(await check("ingest_throttled")).toMatchObject({ level: "warn", apps: [{ id, name: "A" }] });
    clock += 25 * 60 * MINUTE;
    expect(await check("ingest_throttled")).toMatchObject({ level: "ok" });
  });

  it("goes away with the app", async () => {
    await limit(60);
    await fill();
    db.prepare("DELETE FROM apps WHERE id = ?").run(id);
    expect(db.prepare("SELECT COUNT(*) n FROM ingest_limits").get()).toEqual({ n: 0 });
    expect((await send(1)).status).toBe(401);
  });
});
