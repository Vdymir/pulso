import { beforeEach, expect, it } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const COLUMNS = "app_version, build_number, runtime_version, update_id, channel, release_id, deployment_id, environment";
const ctx = {
  platform: "ios",
  appVersion: "2.1.0",
  buildNumber: "42",
  runtimeVersion: "1.0.0",
  updateId: "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10",
  channel: "production",
  releaseId: "checkout-2.1.0",
  deploymentId: "deploy-7",
  environment: "production",
};
const stored = {
  app_version: "2.1.0",
  build_number: "42",
  runtime_version: "1.0.0",
  update_id: "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10",
  channel: "production",
  release_id: "checkout-2.1.0",
  deployment_id: "deploy-7",
  environment: "production",
};
const unknown = Object.fromEntries(Object.keys(stored).map((column) => [column, null]));

let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let key: string;

const ingest = async (events: Record<string, unknown>[]) => {
  const body = { events: events.map((e, i) => ({ ts: nowMillis() - 1000 + i, sessionId: "s1", userId: "buyer", ...e })) };
  const res = await app.request(`/v1/ingest?key=${key}`, { method: "POST", body: JSON.stringify(body) });
  return res.json();
};
const api = async (path: string) =>
  (await (await app.request(`/api/apps/${appId}/${path}`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as any;
const row = (table: string, id: string) => ({ ...db.prepare(`SELECT ${COLUMNS} FROM ${table} WHERE id = ?`).get(id) });

const track = { kind: "track", name: "opened" };
const perf = { kind: "perf", name: "app.start", value: 90, unit: "ms" };
const error = { kind: "error", type: "Error", message: "boom", fatal: false };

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

it("stores the whole context with events, sessions, errors and performance, and returns it", async () => {
  const events = [
    { ...track, id: "e", ctx },
    { ...perf, id: "p", ctx },
    { ...error, id: "x", ctx },
  ];
  expect(await ingest(events)).toEqual({ accepted: 3, rejected: 0 });
  for (const [table, id] of [
    ["events", "e"],
    ["perf", "p"],
    ["errors", "x"],
    ["sessions", "s1"],
  ] as const)
    expect(row(table, id)).toEqual(stored);

  const { id: issue } = db.prepare("SELECT id FROM issues").get() as { id: string };
  expect((await api(`issues/${issue}`)).latest).toMatchObject(stored);
  const exported = await api("users/buyer/export");
  for (const kind of ["events", "sessions", "errors", "performance"]) expect(exported[kind][0]).toMatchObject(stored);
});

it("keeps what older clients do not send as unknown, without guessing it from other fields", async () => {
  await ingest([
    { ...track, id: "none" },
    { ...track, id: "channel", ctx: { appVersion: "2.1.0", channel: "production" } },
  ]);
  expect(row("events", "none")).toEqual(unknown);
  expect(row("events", "channel")).toEqual({ ...unknown, app_version: "2.1.0", channel: "production" });
});

it("keeps the context of a session's first event when an update runs in the middle of it", async () => {
  await ingest([{ ...track, id: "before", ctx: { releaseId: "one" } }]);
  await ingest([{ ...track, id: "after", ctx: { releaseId: "two", deploymentId: "deploy-8" } }]);
  expect(row("sessions", "s1")).toEqual({ ...unknown, release_id: "one" });
  expect(row("events", "after")).toEqual({ ...unknown, release_id: "two", deployment_id: "deploy-8" });
});

it("treats blank and redacted values as unknown, and rejects values over the limit like any other field", async () => {
  const events = [
    { ...track, id: "odd", ctx: { releaseId: "  ", deploymentId: "ana@example.com", environment: " preview " } },
    { ...track, id: "long", ctx: { releaseId: "x".repeat(81) } },
  ];
  expect(await ingest(events)).toEqual({ accepted: 1, rejected: 1 });
  expect(row("events", "odd")).toEqual({ ...unknown, environment: "preview" });
});

it("adds the columns to an older database and leaves its rows unknown", () => {
  const path = `${process.env.TMPDIR ?? "/tmp"}/pulso-context-${shortId()}.db`;
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE apps (id TEXT PRIMARY KEY);
    CREATE TABLE perf (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, ts INTEGER NOT NULL, name TEXT NOT NULL, value REAL NOT NULL,
      unit TEXT NOT NULL, session_id TEXT, user_key TEXT, platform TEXT, app_version TEXT, attrs TEXT, update_id TEXT);
    INSERT INTO perf (id, app_id, ts, name, value, unit, update_id) VALUES ('old', 'a', 1, 'app.start', 90, 'ms', 'update');`);
  old.close();
  // Opening it twice must not add a column again.
  openDb(path).close();
  const migrated = openDb(path);
  expect({ ...migrated.prepare(`SELECT ${COLUMNS} FROM perf`).get() }).toEqual({ ...unknown, update_id: "update" });
  migrated.close();
});
