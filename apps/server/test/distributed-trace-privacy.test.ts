// A trace ties a person to spans of the backends: what erasing, exporting and expiring do with that, and old databases.
import { expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the upgrade test needs a real file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { app, HOUR, shops, START, TRACE } from "./helpers/distributed-trace.ts";
import { openWorld, spanId, traceId } from "./helpers/otlp.ts";

const shop = shops();

it("erases the tie with a person, and leaves the figures of the backends as they were", async () => {
  const w = await shop();
  w.db.prepare("INSERT INTO identities (app_id, anonymous_id, user_id, updated_at) VALUES (?, 'device', 'ana', 0)").run(w.id);
  w.phone({ id: app(1) });
  w.phone({ id: app(2), trace: traceId(5), user: "anon:device" });
  w.phone({ id: app(3), trace: traceId(6), user: "luis" });
  await w.backend([
    { id: spanId(1), parent: app(1) },
    { id: spanId(2), parent: spanId(1) },
    { id: spanId(3), parent: app(2), trace: traceId(5) },
    { id: spanId(4), parent: app(3), trace: traceId(6) },
  ]);
  const figures = async () => (await w.api(`${w.base}/backend-operations?from=${START - HOUR}`)).body;
  const before = await figures();
  expect((await w.api(`${w.base}/users/ana`, { method: "DELETE", body: { confirm: "ana" } })).status).toBe(204);

  expect(await figures()).toEqual(before);
  for (const id of [TRACE, traceId(5)]) expect((await w.read(id)).status).toBe(404);
  expect((await w.joined(traceId(6))).requests).toMatchObject([{ backend: { state: "received" } }]);
  const rows = w.rows().map((r) => ({
    trace: Buffer.from(r.trace_id).toString("hex"),
    parent: r.parent_id && Buffer.from(r.parent_id).toString("hex"),
  }));
  expect(rows.map((r) => r.parent)).toEqual([null, spanId(1), null, app(3)]);
  // The spans of one trace are still together.
  expect(rows[0]!.trace).toBe(rows[1]!.trace);
  expect(new Set(rows.map((r) => r.trace)).size).toBe(3);
  expect((await w.joined(rows[0]!.trace)).unlinked).toMatchObject({ reasons: ["no_parent"], spans: [{}, {}] });
});

it("exports the spans under the requests of the person, says what they are, and nothing of others", async () => {
  const w = await shop();
  w.phone({ id: app(1) });
  w.phone({ id: app(2), user: "luis" });
  const read = async () => (await w.api(`${w.base}/users/ana/export`)).body;
  expect(await read()).not.toHaveProperty("backendSpans");
  await w.backend([
    { id: spanId(1), parent: app(1), name: "GET /mine", ms: 12.5 },
    { id: spanId(2), parent: spanId(1), name: "SELECT" },
    { id: spanId(3), parent: app(2), name: "GET /theirs" },
    { id: spanId(4), name: "cron" },
  ]);
  const { backendSpans } = await read();
  expect(backendSpans).toMatchObject({ truncated: false, note: expect.stringContaining("no user id") });
  expect(backendSpans.spans.map((x: { name: string }) => x.name)).toEqual(["GET /mine", "SELECT"]);
  expect(backendSpans.spans[0]).toMatchObject({ trace_id: TRACE, service: "shop", ts: START, duration_ms: 12.5, status: null });
});

it("puts no person in the tables of the backends", async () => {
  const w = await shop();
  w.phone();
  await w.backend([{ parent: app(1), attributes: { "user.id": "ana", "session.id": "session-1", "enduser.id": "ana" } }]);
  await w.joined();
  expect(JSON.stringify(w.rows())).not.toMatch(/"ana"|session-1/);
});

it("stores whether a request carried the context, also in a database from before it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pulso-join-"));
  try {
    const path = join(dir, "old.db");
    const old = openWorld({}, openDb(path));
    const { id, publicKey } = await old.newApp();
    const event = (n: number, more: object) => ({
      id: `e${n}`,
      kind: "perf",
      name: "http.request",
      ts: START,
      value: 5,
      unit: "ms",
      traceId: TRACE,
      spanId: app(n),
      ...more,
    });
    const send = async (w: typeof old, events: object[]) => {
      const res = await w.app.request(`/v1/ingest?key=${publicKey}`, { method: "POST", body: JSON.stringify({ events }) });
      return res.json();
    };
    expect(await send(old, [event(1, {})])).toEqual({ accepted: 1, rejected: 0 });
    old.db.exec("ALTER TABLE perf DROP COLUMN propagated");
    old.db.close();

    openDb(path).close();
    const w = openWorld({}, openDb(path));
    const events = [event(2, { propagated: true }), event(3, { propagated: false }), event(4, { propagated: "yes" })];
    expect(await send(w, events)).toEqual({ accepted: 2, rejected: 1 });
    const { requests } = (await w.api(`/api/apps/${id}/distributed-traces/${TRACE}`)).body;
    expect(requests.map((r: { propagated: boolean | null }) => r.propagated)).toEqual([null, true, false]);
    w.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("adds the trace to the timeline of a session only when a backend may have continued it", async () => {
  const w = await shop();
  w.phone({ id: app(1), propagated: null });
  w.phone({ id: app(2), propagated: false, at: 1 });
  w.phone({ id: app(3), propagated: true, at: 2, trace: traceId(8) });
  const items = async () => (await w.api(`${w.base}/users/ana/sessions/session-1`)).body.items as { traceId?: string }[];
  expect((await items()).map((i) => i.traceId)).toEqual([undefined, undefined, traceId(8)]);
  expect((await items())[0]).not.toHaveProperty("traceId");
  await w.backend([{ parent: app(1) }]);
  expect((await items()).map((i) => i.traceId)).toEqual([TRACE, TRACE, traceId(8)]);
});
