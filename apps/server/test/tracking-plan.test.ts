import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import {
  MAX_EXTRA_PROPS,
  MAX_PLAN_EVENTS,
  MAX_UNEXPECTED,
  RESERVED_TRACK_EVENTS,
  SAMPLE_SIZE,
  trackingPlanSchema,
} from "../src/tracking-plan.ts";
import { DAY, nowMillis } from "../src/util.ts";

// The protocol generator is plain JavaScript without types; load it by path so the type check leaves it alone.
const generatorPath = "../../../protocol/generate-events.mjs";
const { generate } = (await import(generatorPath)) as { generate: (plan: unknown) => Record<string, string> };

const ADMIN = "adm_test";
// Noon UTC, so "today" holds data from the morning.
const NOW = Date.UTC(2026, 5, 15, 12);
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let appId: string;
let otherAppId: string;

type Res = { status: number; body: any };

const call = async (path: string, init: { method?: string; body?: unknown; raw?: string; bearer?: string | null } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-requested-with": "pulso" };
  if (init.bearer !== null) headers.authorization = `Bearer ${init.bearer ?? ADMIN}`;
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers,
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as Res;
};
const check = (body: unknown, opts: { bearer?: string | null; app?: string } = {}) =>
  call(`/api/apps/${opts.app ?? appId}/plan-check`, { method: "POST", body, ...opts });
const token = async (scopes: string[], appIds: string[] | null = null) =>
  (await call("/api/access/tokens", { method: "POST", body: { name: scopes.join("+"), scopes, appIds } })).body.secret as string;

let seq = 0;
const event = (o: { name: string; props?: unknown; at?: number; kind?: string; app?: string; raw?: string | null }) =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, props) VALUES (?,?,?,?,?,?,?,?)")
    .run(
      `e${++seq}`,
      o.app ?? appId,
      o.kind ?? "track",
      o.name,
      o.at ?? NOW - 1000 - seq,
      NOW,
      "u1",
      o.raw !== undefined ? o.raw : o.props === undefined ? null : JSON.stringify(o.props),
    );

const tableCounts = () =>
  Object.fromEntries(
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
    ).map(({ name }) => [name, (db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get() as { n: number }).n]),
  );

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid/", now: () => NOW });
  appId = (await call("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
  otherAppId = (await call("/api/apps", { method: "POST", body: { name: "Other" } })).body.id;
  seq = 0;
});

describe("tracking plan format", () => {
  const accepts = (plan: unknown) => {
    try {
      generate(plan);
      return true;
    } catch {
      return false;
    }
  };
  it("accepts exactly what the protocol generator accepts, within the size limits", async () => {
    const plans: unknown[] = [
      await Bun.file(new URL("../../../protocol/events.json", import.meta.url)).json(),
      {},
      { demo_tap: {} },
      { a: { b: "string", c: "number", d: "boolean" } },
      { ["x" + "a".repeat(119)]: {} },
      { ["x" + "a".repeat(120)]: {} },
      { Purchase: {} },
      { "1st": {} },
      { "with-dash": {} },
      { ok: { Price: "number" } },
      { ok: { price: "Number" } },
      { ok: { price: "integer" } },
      { ok: { price: 1 } },
      { ok: [] },
      { ok: null },
      { ok: "string" },
      [],
      null,
      "plan",
    ];
    for (const plan of plans) expect([plan, trackingPlanSchema.safeParse(plan).success]).toEqual([plan, accepts(plan)]);
  });

  it("caps the number of events and props", () => {
    const many = (n: number, value: unknown) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`e${i}`, value]));
    expect(trackingPlanSchema.safeParse(many(MAX_PLAN_EVENTS, {})).success).toBe(true);
    expect(trackingPlanSchema.safeParse(many(MAX_PLAN_EVENTS + 1, {})).success).toBe(false);
    expect(trackingPlanSchema.safeParse({ a: many(50, "string") }).success).toBe(true);
    expect(trackingPlanSchema.safeParse({ a: many(51, "string") }).success).toBe(false);
  });
});

describe("POST /api/apps/:appId/plan-check", () => {
  it("needs read access to the app and does not write anything", async () => {
    event({ name: "demo_tap" });
    const plan = { plan: { demo_tap: {} } };
    expect((await check(plan, { bearer: null })).status).toBe(401);
    expect((await check(plan, { bearer: "nope" })).status).toBe(401);
    expect((await check(plan, { bearer: await token(["sourcemaps"]) })).status).toBe(403);
    // A token limited to another app sees this one as missing, like an app that does not exist.
    expect((await check(plan, { bearer: await token(["read"], [otherAppId]) })).status).toBe(404);
    expect((await check(plan, { app: "missing" })).status).toBe(404);

    const reader = await token(["read"], [appId]);
    const before = tableCounts();
    const ok = await check(plan, { bearer: reader });
    expect(ok.status).toBe(200);
    expect(ok.body.summary).toMatchObject({ plannedEvents: 1, seenEvents: 1 });
    expect(tableCounts()).toEqual(before);

    // A browser session without the CSRF header cannot post; a bearer token never needs it.
    const res = await app.request(`/api/apps/${appId}/plan-check`, {
      method: "POST",
      headers: { authorization: `Bearer ${reader}` },
      body: JSON.stringify(plan),
    });
    expect(res.status).toBe(200);
  });

  it("rejects invalid plans, windows and oversized bodies", async () => {
    const bad = async (body: unknown) => {
      const res = await check(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid tracking plan");
      return res.body.detail as string;
    };
    // A bad name says why, not zod's generic "Invalid key in record".
    const rule = "Use a lowercase letter, then lowercase letters, digits or underscores, up to 120";
    expect(await bad({ plan: { "Purchase Completed": {} } })).toBe(`plan.Purchase Completed: ${rule}`);
    expect(await bad({ plan: { ok: { fromBackground: "boolean" } } })).toBe(`plan.ok.fromBackground: ${rule}`);
    expect(await bad({ plan: { ok: { price: "integer" } } })).toContain("plan.ok.price");
    expect(await bad({ plan: {} })).toContain("at least one event");
    expect(await bad({ plan: { ok: {} }, days: 0 })).toContain("days");
    expect(await bad({ plan: { ok: {} }, days: 91 })).toContain("days");
    expect(await bad({ plan: { ok: {} }, days: 1.5 })).toContain("days");
    expect(await bad({ days: 7 })).toContain("plan");
    expect((await call(`/api/apps/${appId}/plan-check`, { method: "POST", raw: "{not json" })).status).toBe(400);
    const huge = { plan: { ok: {} }, padding: "x".repeat(300_000) };
    expect((await check(huge)).status).toBe(413);
  });

  it("reports missing, drifting, unexpected and matching events with counts only", async () => {
    // purchase_completed: 3 good events, one without price, one with a string price, one with a null price and
    // an unplanned prop holding personal data.
    for (let i = 0; i < 3; i++) event({ name: "purchase_completed", props: { product: "premium", price: 9.99 } });
    event({ name: "purchase_completed", props: { product: "premium" } });
    event({ name: "purchase_completed", props: { product: "basic", price: "9.99" } });
    event({ name: "purchase_completed", props: { product: "basic", price: null, email: "ana@example.invalid" } });
    event({ name: "trial_started", props: { annual: true } });
    event({ name: "trial_started", props: { annual: false } });
    // Not counted: screens, other apps, and events outside the window.
    event({ name: "signup_completed", kind: "screen" });
    event({ name: "signup_completed", app: otherAppId });
    event({ name: "purchase_completed", app: otherAppId, props: { price: "wrong" } });
    event({ name: "signup_completed", at: NOW - 8 * DAY });
    // Unexpected events, and reserved ones that never are.
    event({ name: "purchase_complete", props: { price: 1 } });
    event({ name: "purchase_complete" });
    event({ name: "debug_ping" });
    for (const name of RESERVED_TRACK_EVENTS) event({ name });

    const res = await check({
      plan: {
        purchase_completed: { product: "string", price: "number" },
        trial_started: { annual: "boolean" },
        signup_completed: { method: "string" },
      },
      days: 7,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      range: { from: Math.floor(NOW / DAY) * DAY - 6 * DAY, to: NOW, days: 7 },
      limits: { sampleSize: SAMPLE_SIZE, unexpectedEvents: MAX_UNEXPECTED, extraProps: MAX_EXTRA_PROPS },
      summary: { plannedEvents: 3, seenEvents: 2, missingEvents: 1, driftEvents: 1, unexpectedEvents: 2 },
      events: [
        {
          name: "purchase_completed",
          status: "drift",
          count: 6,
          sampled: 6,
          missingProps: [{ prop: "price", events: 1 }],
          typeMismatches: [
            { prop: "price", expected: "number", actual: "null", events: 1 },
            { prop: "price", expected: "number", actual: "string", events: 1 },
          ],
          extraProps: { props: [{ prop: "email", events: 1 }], omitted: 0 },
        },
        {
          name: "trial_started",
          status: "ok",
          count: 2,
          sampled: 2,
          missingProps: [],
          typeMismatches: [],
          extraProps: { props: [], omitted: 0 },
        },
        {
          name: "signup_completed",
          status: "missing",
          count: 0,
          sampled: 0,
          missingProps: [],
          typeMismatches: [],
          extraProps: { props: [], omitted: 0 },
        },
      ],
      unexpected: {
        events: [
          { name: "purchase_complete", count: 2 },
          { name: "debug_ping", count: 1 },
        ],
        omitted: 0,
      },
    });
    // No prop values leave the server.
    const text = JSON.stringify(res.body);
    for (const value of ["premium", "basic", "9.99", "ana@example.invalid", "wrong"]) expect(text).not.toContain(value);
  });

  it("checks props on a bounded sample of the newest events and says so", async () => {
    // The oldest events lack the prop; only the newest SAMPLE_SIZE are read.
    for (let i = 0; i < 5; i++) event({ name: "tap", props: {}, at: NOW - 3 * DAY - i });
    for (let i = 0; i < SAMPLE_SIZE; i++) event({ name: "tap", props: { x: 1 }, at: NOW - DAY - i });
    const res = await check({ plan: { tap: { x: "number" } } });
    expect(res.body.events[0]).toMatchObject({ status: "ok", count: SAMPLE_SIZE + 5, sampled: SAMPLE_SIZE, missingProps: [] });
    expect(res.body.limits.sampleSize).toBe(SAMPLE_SIZE);
    expect(res.body.range.days).toBe(30);
  });

  it("lists bounded names and withholds those that look like personal data", async () => {
    const props: Record<string, number> = { "ana@example.invalid": 1, "https://x.invalid": 1 };
    for (let i = 0; i < MAX_EXTRA_PROPS + 3; i++) props[`extra_${String(i).padStart(2, "0")}`] = 1;
    event({ name: "tap", props });
    for (let i = 0; i < MAX_UNEXPECTED + 4; i++) event({ name: `noise_${String(i).padStart(3, "0")}` });
    event({ name: "user ana@example.invalid" });
    event({ name: "x".repeat(121) });

    const res = await check({ plan: { tap: {} } });
    const tap = res.body.events[0];
    expect(tap.status).toBe("drift");
    expect(tap.extraProps.props).toHaveLength(MAX_EXTRA_PROPS);
    expect(tap.extraProps.props[0]).toEqual({ prop: "extra_00", events: 1 });
    expect(tap.extraProps.omitted).toBe(3 + 2);
    expect(res.body.unexpected.events).toHaveLength(MAX_UNEXPECTED);
    expect(res.body.unexpected.omitted).toBe(4 + 2);
    expect(res.body.summary.unexpectedEvents).toBe(MAX_UNEXPECTED + 6);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("@");
    expect(text).not.toContain("://");
  });

  it("reads props that are not a JSON object as no props", async () => {
    event({ name: "tap", raw: "[1,2]" });
    event({ name: "tap", raw: "not json" });
    event({ name: "tap", raw: null });
    const res = await check({ plan: { tap: { x: "string" } } });
    expect(res.status).toBe(200);
    expect(res.body.events[0]).toMatchObject({
      count: 3,
      sampled: 3,
      missingProps: [{ prop: "x", events: 3 }],
      typeMismatches: [],
    });
  });

  it("checks reserved events when the plan lists them, after ingest kept only their props", async () => {
    const now = nowMillis();
    app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid/" });
    const { publicKey } = (await call("/api/apps", { method: "POST", body: { name: "Live" } })).body as {
      publicKey: string;
      id: string;
    };
    const live = (db.prepare("SELECT id FROM apps WHERE public_key = ?").get(publicKey) as { id: string }).id;
    const updated = { version: "2.0", build: "20", previousVersion: "1.9", previousBuild: "19" };
    const ingest = await app.request(`/v1/ingest?key=${publicKey}`, {
      method: "POST",
      body: JSON.stringify({
        events: [
          { id: "a1", ts: now, kind: "track", name: "app_opened", props: { fromBackground: true, url: "https://x.invalid" } },
          { id: "a2", ts: now, kind: "track", name: "app_opened", props: { fromBackground: "yes" } },
          { id: "a3", ts: now, kind: "track", name: "app_updated", props: updated },
          { id: "a4", ts: now, kind: "track", name: "app_updated", props: { ...updated, build: 21 } },
        ],
      }),
    });
    expect(ingest.status).toBe(200);
    const res = await check({ plan: { app_opened: { fromBackground: "boolean" } } }, { app: live });
    // fromBackground is not a valid plan identifier.
    expect(res.status).toBe(400);
    // Catalog props of reserved events, camelCase ones included, are never unplanned; planned ones are still checked.
    const ok = await check({ plan: { app_opened: {}, app_updated: { version: "string", build: "string" } } }, { app: live });
    expect(ok.status).toBe(200);
    expect(ok.body.events).toEqual([
      expect.objectContaining({ name: "app_opened", status: "ok", count: 2, extraProps: { props: [], omitted: 0 } }),
      expect.objectContaining({
        name: "app_updated",
        status: "drift",
        count: 2,
        // Ingest dropped the number build, so one event lacks it.
        missingProps: [{ prop: "build", events: 1 }],
        typeMismatches: [],
        extraProps: { props: [], omitted: 0 },
      }),
    ]);
    expect(ok.body.summary).toMatchObject({ driftEvents: 1, unexpectedEvents: 0 });
    const clean = await check({ plan: { app_opened: {}, app_updated: { version: "string" } } }, { app: live });
    expect(clean.body.summary).toMatchObject({ seenEvents: 2, driftEvents: 0 });
    expect(ok.body.unexpected).toEqual({ events: [], omitted: 0 });
  });

  it("still reports unplanned props of reserved events that are outside their catalog", async () => {
    // Ingest never stores these, but a row written before a catalog change could hold them.
    event({ name: "campaign_open", props: { source: "ads", gclid: "x" } });
    const res = await check({ plan: { campaign_open: { source: "string" } } });
    expect(res.body.events[0]).toMatchObject({
      status: "drift",
      extraProps: { props: [{ prop: "gclid", events: 1 }], omitted: 0 },
    });
  });
});
