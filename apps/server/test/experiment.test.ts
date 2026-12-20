import { DateTime } from "effect";
import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { newcombe, wilson } from "../src/experiment.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
const H = 3_600_000;
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let n = 0;

const get = async (query: string) => {
  const res = await app.request(`/api/apps/${appId}/experiments?${query}`, { headers: { authorization: `Bearer ${ADMIN}` } });
  return { status: res.status, body: (await res.json()) as any };
};
const track = (user: string, name: string, ts: number, props?: Record<string, unknown>) =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, props) VALUES (?,?,?,?,?,?,?,?)")
    .run(`e${n++}`, appId, "track", name, ts, ts, user, props ? JSON.stringify(props) : null);
const expose = (user: string, variant: string, ts: number, experiment = "paywall") =>
  track(user, "experiment_exposure", ts, { experiment, variant });
const purchase = (user: string, price: number, ts: number) =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, ts, environment, raw, received_at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(`r${n++}`, appId, "INITIAL_PURCHASE", user, price, ts, "PRODUCTION", "{}", ts);

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Experiments" }),
  });
  appId = ((await res.json()) as { id: string }).id;
});

describe("statistics", () => {
  it("matches published Wilson and Newcombe intervals", () => {
    // Newcombe (1998), example (a): 56/70 vs 48/80 → difference 0.2, 95% CI 0.0524 to 0.3339.
    const a = wilson(48, 80);
    const b = wilson(56, 70);
    expect(a.low).toBeCloseTo(0.4904, 3);
    const d = newcombe(a, b);
    expect(d.difference).toBeCloseTo(0.2, 6);
    expect(d.low).toBeCloseTo(0.0524, 3);
    expect(d.high).toBeCloseTo(0.3339, 3);
  });
});

describe("GET /api/apps/:appId/experiments", () => {
  it("starts a fresh cohort when a reused key gets a run start", async () => {
    const now = nowMillis();
    const runStart = now - 5 * H;
    // u1 took part in an earlier run with the same key, then again in the new one.
    expose("u1", "b", now - 10 * H);
    expose("u1", "control", now - 4 * H);
    track("u1", "buy", now - 3 * H);
    expose("u2", "b", now - 4 * H);
    const before = (await get("key=paywall&goal=buy&days=2")).body;
    // Without a run start, u1 stays in the earlier run's variant.
    expect(before.map((r: any) => [r.variant, r.users, r.crossovers])).toEqual([["b", 2, 1]]);
    const run = (await get(`key=paywall&goal=buy&days=2&start=${DateTime.formatIso(DateTime.makeUnsafe(runStart))}`)).body;
    expect(run.map((r: any) => [r.variant, r.users, r.converted])).toEqual([
      ["b", 1, 0],
      ["control", 1, 1],
    ]);
    expect(run.find((r: any) => r.variant === "control").isControl).toBe(true);
  });

  it("ignores conversions after the run end or the conversion window", async () => {
    const now = nowMillis();
    expose("u1", "control", now - 10 * H);
    track("u1", "buy", now - 2 * H);
    purchase("u1", 9.99, now - 2 * H);
    expose("u2", "control", now - 10 * H);
    track("u2", "buy", now - 9 * H);
    const all = (await get("key=paywall&goal=buy&days=2")).body;
    expect(all[0]).toMatchObject({ users: 2, converted: 2, revenue: 9.99 });
    const ended = (await get(`key=paywall&goal=buy&days=2&end=${now - 5 * H}`)).body;
    expect(ended[0]).toMatchObject({ users: 2, converted: 1, revenue: 0 });
    const windowed = (await get("key=paywall&goal=buy&days=2&windowHours=2")).body;
    expect(windowed[0]).toMatchObject({ users: 2, converted: 1 });
  });

  it("compares every variant with the control and reports crossovers", async () => {
    const now = nowMillis();
    for (let i = 0; i < 120; i++) {
      expose(`c${i}`, "control", now - 10 * H);
      if (i < 12) track(`c${i}`, "buy", now - 9 * H);
      expose(`t${i}`, "treatment", now - 10 * H);
      if (i < 36) track(`t${i}`, "buy", now - 9 * H);
    }
    expose("t0", "control", now - 8 * H);
    const rows = (await get("key=paywall&goal=buy&days=2")).body;
    const control = rows.find((r: any) => r.variant === "control");
    const treatment = rows.find((r: any) => r.variant === "treatment");
    expect(control).toMatchObject({ isControl: true, vsControl: null, crossovers: 0 });
    expect(treatment).toMatchObject({ isControl: false, crossovers: 1, rate: 0.3 });
    expect(treatment.vsControl).toMatchObject({ control: "control", significant: true, lowSample: false });
    expect(treatment.vsControl.difference).toBeCloseTo(0.2, 6);
    expect(treatment.vsControl.relativeLift).toBeCloseTo(2, 6);
    expect(treatment.vsControl.low).toBeGreaterThan(0);
    expect(treatment.vsControl.arpuDifference).toBe(0);

    const flipped = (await get("key=paywall&goal=buy&days=2&control=treatment")).body;
    const c = flipped.find((r: any) => r.variant === "control");
    expect(c.vsControl.difference).toBeCloseTo(-0.2, 6);
    expect(c.vsControl.significant).toBe(true);
  });

  it("flags low samples and validates run options", async () => {
    const now = nowMillis();
    expose("a", "control", now - H);
    expose("b", "treatment", now - H);
    track("b", "buy", now - H / 2);
    const rows = (await get("key=paywall&goal=buy")).body;
    expect(rows[1].vsControl).toMatchObject({ significant: false, lowSample: true });
    expect((await get("key=paywall&goal=buy&start=nope")).status).toBe(400);
    expect((await get(`key=paywall&goal=buy&start=${now}&end=${now - H}`)).status).toBe(400);
    expect((await get("key=paywall&goal=buy&windowHours=0")).status).toBe(400);
  });
});
