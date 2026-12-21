import { DateTime } from "effect";
import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { experiment, type ExperimentOptions, newcombe, wilson } from "../src/experiment.ts";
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

describe("experiment()", () => {
  type Event = { user: string | null; kind: string; name: string; ts: number; experiment?: string; variant?: unknown };
  type Revenue = { user: string; ts: number; price: number | null; environment: string | null };
  const T0 = Date.UTC(2026, 0, 1);
  const range = { from: T0, to: T0 + 100 * H };
  /** A variant as text the way the JavaScript SDK sends it, or undefined when the exposure has no usable variant. */
  const variantOf = (value: unknown) =>
    typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;

  /** The definition of experiment() spelled out over plain arrays, to check the SQL and its window matching. */
  const reference = (events: Event[], revenue: Revenue[], key: string, goal: string, options: ExperimentOptions) => {
    const from = options.start ?? range.from;
    const to = options.end ?? range.to;
    const exposures = new Map<string, Event[]>();
    // Array order is insertion (rowid) order, and the sort is stable, so ties on ts keep it.
    for (const e of [...events].sort((a, b) => a.ts - b.ts)) {
      if (e.kind !== "track" || e.name !== "experiment_exposure" || e.user === null || e.experiment !== key) continue;
      if (variantOf(e.variant) === undefined) continue;
      if (e.ts > to || (options.start !== undefined && e.ts < options.start)) continue;
      exposures.set(e.user, [...(exposures.get(e.user) ?? []), e]);
    }
    const arms = new Map<string, { variant: string; users: number; converted: number; revenue: number; crossovers: number }>();
    for (const [user, [first, ...later]] of exposures) {
      if (!first || first.ts < from) continue;
      const variant = variantOf(first.variant) as string;
      const until = options.windowMs === undefined ? to : Math.min(to, first.ts + options.windowMs);
      const inside = (ts: number) => ts >= first.ts && ts <= until;
      const arm = arms.get(variant) ?? { variant, users: 0, converted: 0, revenue: 0, crossovers: 0 };
      arms.set(variant, arm);
      arm.users++;
      if (events.some((e) => e.user === user && e.kind === "track" && e.name === goal && inside(e.ts))) arm.converted++;
      if (later.some((e) => variantOf(e.variant) !== variant)) arm.crossovers++;
      for (const r of revenue)
        if (r.user === user && (r.environment ?? "PRODUCTION") === "PRODUCTION" && r.price !== null && inside(r.ts))
          arm.revenue += r.price;
    }
    return [...arms.values()].sort((a, b) => (a.variant < b.variant ? -1 : 1));
  };

  it("matches a direct computation on randomized runs and their edge cases", () => {
    const runs: ExperimentOptions[] = [
      {},
      { windowMs: 10 * H },
      { start: T0 + 20 * H },
      { start: T0 + 20 * H, end: T0 + 80 * H },
      { start: T0 + 20 * H, end: T0 + 80 * H, windowMs: 6 * H },
      { end: T0 + 60 * H, windowMs: 24 * H },
    ];
    for (let seed = 1; seed <= 5; seed++) {
      const local = openDb(":memory:");
      local
        .prepare("INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_a', 'x', 0)")
        .run();
      const insertEvent = local.prepare(
        "INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, props) VALUES (?, 'a', ?, ?, ?, ?, ?, ?)",
      );
      const insertRevenue = local.prepare(
        "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, ts, environment, raw, received_at) VALUES (?, 'a', 'X', ?, ?, ?, ?, '{}', ?)",
      );
      const events: Event[] = [];
      const revenue: Revenue[] = [];
      let id = 0;
      const event = (e: Event) => {
        events.push(e);
        const props =
          e.experiment === undefined ? null : JSON.stringify({ experiment: e.experiment, variant: e.variant ?? undefined });
        insertEvent.run(`e${id++}`, e.kind, e.name, e.ts, e.ts, e.user, props);
      };
      const expose = (user: string | null, variant: unknown, ts: number, experiment = "paywall") =>
        event({ user, kind: "track", name: "experiment_exposure", ts, experiment, variant });
      const convert = (user: string, ts: number, kind = "track", name = "buy") => event({ user, kind, name, ts });
      const pay = (user: string, ts: number, price: number | null, environment: string | null = "PRODUCTION") => {
        revenue.push({ user, ts, price, environment });
        insertRevenue.run(`r${id++}`, user, price, ts, environment, ts);
      };

      // Edge cases on the run bounds of the runs above (start T0+20h, end T0+80h, windows of 6h and 10h).
      expose("at-start", "control", T0 + 20 * H);
      convert("at-start", T0 + 20 * H);
      expose("at-end", "b", T0 + 80 * H);
      convert("at-end", T0 + 80 * H);
      expose("late-convert", "control", T0 + 30 * H);
      convert("late-convert", T0 + 29 * H); // before the exposure: never counts
      convert("late-convert", T0 + 36 * H); // exactly at the 6h window end
      convert("late-convert", T0 + 40 * H); // exactly at the 10h window end
      expose("twice", "b", T0 + 40 * H);
      expose("twice", "control", T0 + 40 * H); // same instant: the first inserted wins
      expose("twice", "b", T0 + 50 * H);
      expose("reused", "b", T0 + 5 * H); // an earlier run with the same key
      expose("reused", "control", T0 + 25 * H);
      convert("reused", T0 + 10 * H);
      expose("no-variant", null, T0 + 30 * H); // skipped: the user joins at their first exposure with a variant
      expose("no-variant", "b", T0 + 31 * H);
      expose("blank-later", "control", T0 + 30 * H);
      expose("blank-later", null, T0 + 31 * H); // skipped: not a crossover
      expose("object-first", { name: "b" }, T0 + 30 * H); // objects are no variant either
      expose("object-first", "control", T0 + 32 * H);
      convert("object-first", T0 + 31 * H); // before the exposure that places the user
      expose("numeric", 2, T0 + 30 * H); // a number is the same variant as its text
      expose("numeric", "2", T0 + 31 * H);
      expose("text-then-number", "2", T0 + 30 * H);
      expose("text-then-number", 2, T0 + 31 * H);
      convert("text-then-number", T0 + 32 * H);
      expose("boolean", true, T0 + 30 * H);
      expose("boolean", "true", T0 + 31 * H);
      expose("boolean", false, T0 + 32 * H); // another variant: a crossover
      expose("fraction", 1.5, T0 + 30 * H);
      expose("fraction", "1.5", T0 + 31 * H);
      expose(null, "control", T0 + 30 * H); // anonymous exposures do not count
      expose("other-key", "control", T0 + 30 * H, "onboarding");
      convert("other-key", T0 + 31 * H);
      expose("screen-goal", "b", T0 + 30 * H);
      convert("screen-goal", T0 + 31 * H, "screen");
      expose("payer", "b", T0 + 30 * H);
      pay("payer", T0 + 29 * H, 4.99); // before the exposure
      pay("payer", T0 + 31 * H, 9.99);
      pay("payer", T0 + 32 * H, -9.99); // refund
      pay("payer", T0 + 33 * H, 19.99, "SANDBOX");
      pay("payer", T0 + 34 * H, 2.49, null); // no environment counts as production
      pay("payer", T0 + 35 * H, null);
      expose("refunded", "control", T0 + 30 * H);
      pay("refunded", T0 + 30 * H, -4.99);
      expose("sandbox-only", "b", T0 + 30 * H);
      pay("sandbox-only", T0 + 31 * H, 9.99, "SANDBOX");

      // Random users on an hourly grid, so ties with the bounds and windows are common.
      let state = seed;
      const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
      const hour = (lo: number, hi: number) => T0 + (lo + Math.floor(random() * (hi - lo + 1))) * H;
      const variants = ["control", "b", "c"];
      for (let u = 0; u < 120; u++) {
        const user = `u${u}`;
        const exposedAt = hour(0, 100);
        expose(user, variants[u % 3] as string, exposedAt);
        for (let k = Math.floor(random() * 3); k > 0; k--)
          expose(user, variants[Math.floor(random() * 3)] as string, hour(0, 100));
        for (let k = Math.floor(random() * 4); k > 0; k--) convert(user, hour(0, 100));
        for (let k = Math.floor(random() * 3); k > 0; k--)
          pay(
            user,
            hour(0, 100),
            [9.99, 4.99, -9.99, 0.99][Math.floor(random() * 4)] as number,
            ["PRODUCTION", "SANDBOX", null][Math.floor(random() * 3)] as string | null,
          );
      }

      for (const options of runs) {
        const actual = experiment(local, "a", "paywall", "buy", range, options);
        const expected = reference(events, revenue, "paywall", "buy", options);
        expect(actual.map(({ variant, users, converted, crossovers }) => ({ variant, users, converted, crossovers }))).toEqual(
          expected.map(({ variant, users, converted, crossovers }) => ({ variant, users, converted, crossovers })),
        );
        actual.forEach((arm, i) => expect(arm.revenue).toBeCloseTo(expected[i]?.revenue ?? NaN, 9));
      }
      local.close();
    }
  });
});
