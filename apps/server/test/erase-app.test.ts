import { beforeEach, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
let db: DB;
let app: ReturnType<typeof createApp>;
let gone: { id: string; publicKey: string };
let kept: { id: string; publicKey: string };

const api = (path: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { authorization: `Bearer ${ADMIN}` } });
const create = async (name: string) => {
  const res = await api("/api/apps", { method: "POST", body: JSON.stringify({ name }) });
  return (await res.json()) as { id: string; publicKey: string };
};
const ingest = (key: string, id: string) =>
  app.request(`/v1/ingest?key=${key}`, {
    method: "POST",
    body: JSON.stringify({
      events: [
        { id: `${id}-1`, kind: "track", name: "open", ts: nowMillis(), anonymousId: "anon", sessionId: `${id}-s` },
        { id: `${id}-2`, kind: "identify", ts: nowMillis(), anonymousId: "anon", userId: "u1" },
        { id: `${id}-3`, kind: "error", ts: nowMillis(), userId: "u1", type: "E", message: "boom", fatal: false },
        { id: `${id}-4`, kind: "perf", ts: nowMillis(), userId: "u1", name: "app.start", value: 300, unit: "ms" },
      ],
    }),
  });
const fill = (appId: string, rows: number) =>
  db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows})
       INSERT INTO events (id, app_id, kind, name, ts, received_at) SELECT 'e' || i, ?, 'track', 'x', 1, 1 FROM n`,
    )
    .run(appId);

/** Rows of an app in every table that names one, without the audit log, which outlives it. */
const rowsOf = (appId: string) => {
  const tables = db
    .prepare(
      "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'app_id' AND m.name != 'audit_log'",
    )
    .all() as { name: string }[];
  const count = (table: string) => (db.prepare(`SELECT count(*) n FROM ${table} WHERE app_id = ?`).get(appId) as { n: number }).n;
  return Object.fromEntries(tables.map(({ name }) => [name, count(name)] as const).filter(([, n]) => n > 0));
};
const deletions = async () =>
  ((await (await api("/api/audit?action=app.delete")).json()) as { entries: { appId: string; details: unknown }[] }).entries;

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid" });
  gone = await create("Gone");
  kept = await create("Kept");
  expect((await ingest(gone.publicKey, "a")).status).toBe(200);
  expect((await ingest(kept.publicKey, "b")).status).toBe(200);
});

it("deletes an app with all its data, and nothing of the others", async () => {
  const before = rowsOf(kept.id);
  for (const table of ["events", "sessions", "errors", "issues", "perf", "users", "identities"])
    expect(rowsOf(gone.id)[table]).toBeGreaterThan(0);

  expect((await api(`/api/apps/${gone.id}`, { method: "DELETE" })).status).toBe(204);
  expect(rowsOf(gone.id)).toEqual({});
  expect(rowsOf(kept.id)).toEqual(before);
  expect((await ingest(gone.publicKey, "c")).status).toBe(401);
  expect((await api(`/api/apps/${gone.id}`, { method: "DELETE" })).status).toBe(404);
  expect(await deletions()).toEqual([expect.objectContaining({ appId: gone.id, details: { name: "Gone" } })]);
});

it("answers other requests while it deletes a large app", async () => {
  fill(gone.id, 12_000);
  const left = () => (db.prepare("SELECT count(*) n FROM events WHERE app_id = ?").get(gone.id) as { n: number }).n;
  const all = left();
  const seen: number[] = [];
  let done = false;
  const deleted = api(`/api/apps/${gone.id}`, { method: "DELETE" }).then((res) => ((done = true), res));
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    seen.push(left());
  }
  expect((await deleted).status).toBe(204);
  // Another task ran between two chunks and saw the app half deleted.
  expect(seen.some((n) => n > 0 && n < all)).toBe(true);
  expect(left()).toBe(0);
});

it("finishes and is recorded when the client disconnects", async () => {
  fill(gone.id, 12_000);
  const client = new AbortController();
  const deleted = api(`/api/apps/${gone.id}`, { method: "DELETE", signal: client.signal }).catch(() => null);
  const events = () => rowsOf(gone.id).events ?? 0;
  const all = events();
  while (events() === all) await new Promise((resolve) => setImmediate(resolve));
  expect(events()).toBeGreaterThan(0);
  client.abort();
  await deleted;
  while ((await deletions()).length === 0) await new Promise((resolve) => setImmediate(resolve));
  expect(rowsOf(gone.id)).toEqual({});
  expect((await api(`/api/apps/${gone.id}`)).status).toBe(404);
});
