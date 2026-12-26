import { beforeEach, expect, it } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const ROOT = "00f067aa0ba902b7";
const CHILD = "53995c3f42cd8ad8";
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let key: string;

const api = async (path: string) => {
  const res = await app.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });
  return { status: res.status, body: (await res.json()) as any };
};
const ingest = async (events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${key}`, { method: "POST", body: JSON.stringify({ events }) });
  return (await res.json()) as { accepted: number; rejected: number };
};
let seq = 0;
const perf = (o: Record<string, unknown>) => ({
  id: `p${++seq}`,
  ts: nowMillis() - 60_000,
  kind: "perf",
  unit: "ms",
  ctx: { platform: "ios", appVersion: "2.0.0" },
  ...o,
});

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Demo" }),
  });
  ({ id: appId, publicKey: key } = (await res.json()) as { id: string; publicKey: string });
});

it("stores spans and returns a trace as a parent-child tree with offsets", async () => {
  const end = nowMillis() - 60_000;
  const result = await ingest([
    perf({ name: "checkout", value: 300, ts: end, traceId: TRACE, spanId: ROOT, status: "ok" }),
    perf({
      name: "http.request",
      value: 120,
      ts: end - 50,
      traceId: TRACE,
      spanId: CHILD,
      parentSpanId: ROOT,
      status: "error",
      attrs: { method: "POST", host: "api.example.invalid", path: "/orders?token=secret#frag", status: 503 },
    }),
  ]);
  expect(result).toEqual({ accepted: 2, rejected: 0 });

  const list = await api(`/api/apps/${appId}/traces?days=7`);
  expect(list.body.traces).toEqual([
    {
      traceId: TRACE,
      name: "checkout",
      startedAt: end - 300,
      durationMs: 300,
      spans: 2,
      errors: 1,
      platform: "ios",
      appVersion: "2.0.0",
    },
  ]);
  expect((await api(`/api/apps/${appId}/traces?days=7&name=other`)).body.traces).toEqual([]);

  const detail = await api(`/api/apps/${appId}/traces/${TRACE}`);
  expect(detail.status).toBe(200);
  expect(detail.body.spans.map((s: any) => [s.name, s.parentSpanId, s.offsetMs, s.durationMs, s.status])).toEqual([
    ["checkout", null, 0, 300, "ok"],
    ["http.request", ROOT, 130, 120, "error"],
  ]);
  expect(detail.body.spans[1].attrs.path).toBe("/orders");
  expect(JSON.stringify(detail.body)).not.toContain("secret");

  expect((await api(`/api/apps/${appId}/traces/${"a".repeat(32)}`)).status).toBe(404);
  expect((await api(`/api/apps/${appId}/traces/not-a-trace`)).status).toBe(404);
});

it("rejects malformed trace context but keeps plain metrics working", async () => {
  const result = await ingest([
    perf({ name: "a", value: 1, traceId: "0".repeat(32), spanId: ROOT }),
    perf({ name: "b", value: 1, traceId: TRACE.toUpperCase(), spanId: ROOT }),
    perf({ name: "c", value: 1, traceId: TRACE, spanId: "xyz" }),
    perf({ name: "d", value: 1, traceId: TRACE, spanId: ROOT, status: "unknown" }),
    perf({ name: "e", value: 1 }),
  ]);
  expect(result).toEqual({ accepted: 1, rejected: 4 });
  expect((await api(`/api/apps/${appId}/traces?days=7`)).body.traces).toEqual([]);
});

it("groups startup by type and screen loads by screen", async () => {
  await ingest([
    perf({ name: "app.start", value: 800, attrs: { type: "cold" } }),
    perf({ name: "app.start", value: 1000, attrs: { type: "cold" } }),
    perf({ name: "app.start", value: 200, attrs: { type: "warm" } }),
    perf({ name: "app.start", value: 500 }),
    perf({ name: "screen.load", value: 90, attrs: { screen: "Home" } }),
    perf({ name: "screen.load", value: 110, attrs: { screen: "Home" } }),
    perf({ name: "screen.load", value: 400, attrs: { screen: "Checkout" } }),
  ]);
  const { body } = await api(`/api/apps/${appId}/performance?days=7`);
  expect(body.startup.map((s: any) => [s.type, s.count])).toEqual([
    ["cold", 2],
    ["unknown", 1],
    ["warm", 1],
  ]);
  expect(body.screens.map((s: any) => [s.screen, s.count, s.p50])).toEqual([
    ["Home", 2, 100],
    ["Checkout", 1, 400],
  ]);
  for (const key of ["metrics", "http", "trends"]) expect(body).toHaveProperty(key);
});

it("adds the span columns to databases created before tracing", () => {
  // A random name, not one from the clock: test runs that share the temporary folder can start in the same millisecond.
  const path = `${process.env.TMPDIR ?? "/tmp"}/pulso-trace-${shortId()}.db`;
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE apps (id TEXT PRIMARY KEY);
    CREATE TABLE perf (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, ts INTEGER NOT NULL, name TEXT NOT NULL, value REAL NOT NULL,
      unit TEXT NOT NULL, session_id TEXT, user_key TEXT, platform TEXT, app_version TEXT, attrs TEXT);`);
  old.close();
  const migrated = openDb(path);
  const columns = (migrated.prepare("PRAGMA table_info(perf)").all() as { name: string }[]).map((c) => c.name);
  expect(columns).toEqual(expect.arrayContaining(["trace_id", "span_id", "parent_span_id", "status", "update_id"]));
  migrated.close();
});
