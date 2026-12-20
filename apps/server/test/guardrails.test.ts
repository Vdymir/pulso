import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { DAY, nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
const H = 3_600_000;
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let now: number;
let n = 0;

const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};
const saved = (path = "") => `/api/apps/${appId}/experiments/saved${path}`;

const expose = (user: string, variant: string, ts: number) =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, props) VALUES (?,?,?,?,?,?,?,?)")
    .run(`e${n++}`, appId, "track", "experiment_exposure", ts, ts, user, JSON.stringify({ experiment: "paywall", variant }));
const error = (user: string, ts: number, fatal: boolean, session?: string) =>
  db
    .prepare(
      "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, user_key, session_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
    )
    .run(`x${n++}`, appId, "issue", ts, "Error", "boom", fatal ? 1 : 0, fatal ? 0 : 1, user, session ?? null);
const session = (user: string, id: string, start: number, crashed: boolean) =>
  db
    .prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen, crashed) VALUES (?,?,?,?,?,?)")
    .run(appId, id, user, start, start + 10 * 60_000, crashed ? 1 : 0);
const perf = (user: string, name: string, value: number, ts: number) =>
  db
    .prepare("INSERT INTO perf (id, app_id, ts, name, value, unit, user_key) VALUES (?,?,?,?,?,?,?)")
    .run(`p${n++}`, appId, ts, name, value, "ms", user);
const revenue = (user: string, price: number, ts: number, environment = "PRODUCTION") =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, ts, environment, raw, received_at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(`r${n++}`, appId, price < 0 ? "CANCELLATION" : "INITIAL_PURCHASE", user, price, ts, environment, "{}", ts);

const definition = (extra: Record<string, unknown> = {}) => ({
  key: "paywall",
  name: "Paywall",
  control: "control",
  variants: [
    { name: "control", weight: 50 },
    { name: "v2", weight: 50 },
  ],
  goal: "buy",
  status: "running",
  start: now - 10 * DAY,
  ...extra,
});

beforeEach(async () => {
  now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => now });
  appId = (await api("/api/apps", { method: "POST", body: { name: "Guardrails" } })).body.id;
  db.prepare(
    "INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen) VALUES ('issue', ?, 'f', 'Error', 'boom', 0, 0)",
  ).run(appId);

  // 500 users per variant, exposed 9 days ago. v2 crashes six times as often and starts slower; non-fatal
  // errors and refunds are the same in both.
  const exposed = now - 9 * DAY;
  for (const variant of ["control", "v2"]) {
    for (let i = 0; i < 500; i++) {
      const user = `${variant}-${i}`;
      expose(user, variant, exposed);
      const crashed = i < (variant === "v2" ? 60 : 10);
      session(user, `s-${user}`, exposed - 60_000, crashed);
      if (crashed) error(user, exposed + H, true, `s-${user}`);
      if (i % 10 === 0) error(user, exposed + 2 * H, false);
      perf(user, "app.start", (variant === "v2" ? 1500 : 1000) + (i % 5) * 50, exposed + 3 * H);
      perf(user, "screen.load", 300 + (i % 7) * 10, exposed + 3 * H);
      if (i < 100) revenue(user, 9.99, exposed + 4 * H);
      if (i < 5) revenue(user, -9.99, exposed + 5 * H);
    }
  }
  // Outside each user's window or the run, or not production: never counted.
  error("control-400", exposed - H, true);
  error("control-401", now - 11 * DAY, true);
  revenue("control-402", -9.99, exposed + 5 * H, "SANDBOX");
  perf("control-403", "app.start", 99_000, exposed - H);
});

describe("guardrails", () => {
  it("flags a variant that crashes significantly more, per user and per session", async () => {
    const { id } = (await api(saved(), { method: "POST", body: definition() })).body;
    const r = (await api(saved(`/${id}/results`))).body;
    expect(r.guardrails.map((g: any) => g.type)).toEqual(["crashes", "errors", "latency", "refunds"]);
    const crashes = r.guardrails[0];
    expect(crashes).toMatchObject({ type: "crashes", unit: "users", worse: ["v2"] });
    const [control, v2] = crashes.variants;
    expect(control).toMatchObject({
      variant: "control",
      isControl: true,
      n: 500,
      count: 10,
      rate: 0.02,
      vsControl: null,
      worse: false,
    });
    expect(control).toMatchObject({ sessions: 500, crashedSessions: 10, sessionRate: 0.02 });
    expect(v2).toMatchObject({ variant: "v2", n: 500, count: 60, rate: 0.12, worse: true, sessionRate: 0.12 });
    expect(v2.vsControl.difference).toBeCloseTo(0.1, 6);
    expect(v2.vsControl.low).toBeGreaterThan(0);
    expect(v2.vsControl.lowSample).toBe(false);
    // The verdict is about the goal; the guardrail only adds a reason.
    expect(r.verdict.state).toBe("inconclusive");
    expect(r.verdict.reasons).toContain("guardrail");
  });

  it("leaves equal non-fatal errors and refunds unflagged and ignores sandbox refunds", async () => {
    const { id } = (await api(saved(), { method: "POST", body: definition() })).body;
    const r = (await api(saved(`/${id}/results`))).body;
    const errors = r.guardrails.find((g: any) => g.type === "errors");
    expect(errors.worse).toEqual([]);
    expect(errors.variants.map((v: any) => [v.variant, v.n, v.count])).toEqual([
      ["control", 500, 50],
      ["v2", 500, 50],
    ]);
    const refunds = r.guardrails.find((g: any) => g.type === "refunds");
    expect(refunds).toMatchObject({ unit: "payers", worse: [] });
    expect(refunds.variants.map((v: any) => [v.variant, v.n, v.count, v.rate])).toEqual([
      ["control", 100, 5, 0.05],
      ["v2", 100, 5, 0.05],
    ]);
    expect(refunds.variants[1].vsControl.difference).toBeCloseTo(0, 9);
  });

  it("compares p75 latency and flags a variant with more slow users", async () => {
    const { id } = (
      await api(saved(), {
        method: "POST",
        body: definition({ guardrails: [{ type: "latency" }, { type: "latency", name: "screen.load" }] }),
      })
    ).body;
    const r = (await api(saved(`/${id}/results`))).body;
    const [start, screen] = r.guardrails;
    expect(start).toMatchObject({ type: "latency", name: "app.start", threshold: 1150, worse: ["v2"] });
    expect(start.variants[0]).toMatchObject({ variant: "control", n: 500, measurements: 500, p75: 1150 });
    expect(start.variants[1]).toMatchObject({ variant: "v2", count: 500, rate: 1, p75: 1650, p75Difference: 500, worse: true });
    // Users whose median is above the control's p75: the top fifth of the control (value 1200).
    expect(start.variants[0].count).toBe(100);
    expect(screen).toMatchObject({ name: "screen.load", worse: [] });
    expect(screen.variants[1].p75Difference).toBe(0);
  });

  it("shows only the guardrails the experiment lists and validates them", async () => {
    const only = (await api(saved(), { method: "POST", body: definition({ guardrails: [{ type: "refunds" }] }) })).body;
    expect(only.guardrails).toEqual([{ type: "refunds" }]);
    const r = (await api(saved(`/${only.id}/results`))).body;
    expect(r.guardrails.map((g: any) => g.type)).toEqual(["refunds"]);
    expect(r.verdict.reasons).not.toContain("guardrail");
    const none = (await api(saved(), { method: "POST", body: definition({ name: "None", guardrails: [] }) })).body;
    expect((await api(saved(`/${none.id}/results`))).body.guardrails).toEqual([]);

    const duplicate = await api(saved(), {
      method: "POST",
      body: definition({ name: "Twice", guardrails: [{ type: "crashes" }, { type: "crashes" }] }),
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.detail).toBe("guardrails: each guardrail can be listed once");
    expect(
      (await api(saved(), { method: "POST", body: definition({ name: "Bad", guardrails: [{ type: "memory" }] }) })).status,
    ).toBe(400);
  });

  it("gives older experiments the default guardrails", async () => {
    const { id } = (await api(saved(), { method: "POST", body: definition() })).body;
    const row = db.prepare("SELECT definition FROM experiments WHERE id = ?").get(id) as { definition: string };
    const { guardrails: _, ...old } = JSON.parse(row.definition);
    db.prepare("UPDATE experiments SET definition = ? WHERE id = ?").run(JSON.stringify(old), id);
    expect((await api(saved(`/${id}`))).body.guardrails).toEqual([
      { type: "crashes" },
      { type: "errors" },
      { type: "latency", name: "app.start" },
      { type: "refunds" },
    ]);
  });
});
