// The trace of a request is all that ties a log to a person: what erasing and exporting do with it.
import { expect, it } from "bun:test";
import { Effect } from "effect";
import { DAY } from "../src/util.ts";
import { app, shops, START, TRACE } from "./helpers/distributed-trace.ts";
import { SHOP, spanId, traceId } from "./helpers/otlp.ts";
import { type LogInput, logs } from "./helpers/otlp-logs.ts";

const shop = shops();
const ready = async () => {
  const w = await shop();
  const { secret } = await w.newCredential(w.id, { signals: ["logs"], logs: { text: "message" } });
  const write = async (all: LogInput[]) => {
    const sent = await w.send(secret, logs(all, SHOP), { path: "/v1/logs" });
    if (sent.status !== 200 || sent.rejected !== null) throw new Error(`Not stored: ${sent.message}`);
  };
  const search = async (filters = "") =>
    (await w.api(`${w.base}/backend-logs?${filters}`)).body.logs as Record<string, unknown>[];
  const erase = async () => {
    const erased = await w.api(`${w.base}/users/ana`, { method: "DELETE", body: { confirm: "ana" } });
    expect(erased.status).toBe(204);
  };
  const exported = async () => (await w.api(`${w.base}/users/ana/export`)).body;
  return Object.assign(w, { write, search, erase, exported });
};

it("erasing a person leaves their logs without the trace and without a text of their own", async () => {
  const w = await ready();
  w.phone({ id: app(1) });
  w.phone({ id: app(2), trace: traceId(6), user: "luis" });
  await w.write([
    { trace: TRACE, span: spanId(1), body: "order 4512 failed" },
    { trace: traceId(6), span: spanId(2), body: "order 77 failed", at: 1 },
    { body: "order 88 failed", at: 2 },
  ]);
  const bytes = async () => (await w.api(`${w.base}/backend-telemetry`)).body.logs.storage.bytes as number;
  const before = await bytes();
  await w.erase();
  expect(await w.search(`trace=${TRACE}`)).toEqual([]);
  expect((await w.search()).map((l) => [l.message, l.traceId, l.spanId])).toEqual([
    ["order 88 failed", null, null],
    ["order 77 failed", traceId(6), spanId(2)],
    ["order [n] failed", null, null],
  ]);
  expect(await bytes()).toBe(before - "order 4512 failed".length);
});

it("a log that comes after the erasure does not bring the tie back", async () => {
  const w = await ready();
  w.phone({ id: app(1) });
  await w.erase();
  await w.write([
    { trace: TRACE, span: spanId(1), body: "order 4512 failed" },
    { trace: traceId(9), body: "order 5 failed", at: 1 },
  ]);
  expect((await w.search()).map((l) => [l.message, l.traceId])).toEqual([
    ["order 5 failed", traceId(9)],
    ["order [n] failed", null],
  ]);
  // What remembers it is a hash, and it goes when no log of then may stay.
  const remembered = () =>
    w.telemetryDb.prepare("SELECT trace_hash FROM backend_log_erased").all() as { trace_hash: Uint8Array }[];
  expect(remembered()).toHaveLength(1);
  expect(Buffer.from(remembered()[0]!.trace_hash).toString("hex")).not.toBe(TRACE);
  w.now += 3 * DAY + 1;
  await Effect.runPromise(w.app.pruneTelemetry);
  expect(remembered()).toEqual([]);
});

it("remembers nothing when no backend may send logs", async () => {
  const w = await shop();
  w.phone({ id: app(1) });
  await w.api(`${w.base}/users/ana`, { method: "DELETE", body: { confirm: "ana" } });
  expect(w.telemetryDb.prepare("SELECT * FROM backend_log_erased").all()).toEqual([]);
});

it("exports the logs of the requests of a person, says what is not there, and nothing of others", async () => {
  const w = await ready();
  w.phone({ id: app(1) });
  expect(await w.exported()).not.toHaveProperty("backendLogs");
  await w.write([
    { trace: TRACE, span: spanId(1), body: "mine" },
    // Its span did not come, but only this person has something in the trace.
    { trace: TRACE, span: spanId(8), body: "also mine", at: 1 },
    { trace: traceId(5), body: "of another trace" },
    { body: "of no trace" },
  ]);
  const messages = async () => ((await w.exported()).backendLogs.logs as { message: string; ts: number }[]).map((l) => l.message);
  expect((await w.exported()).backendLogs).toMatchObject({
    truncated: false,
    note: expect.stringContaining("no user id"),
    logs: [{ trace_id: TRACE, span_id: spanId(1), ts: START, level: "error", service: "shop" }, {}],
  });
  expect(await messages()).toEqual(["mine", "also mine"]);
  // Somebody else is in the same trace: only what is under the requests of this person.
  w.phone({ id: app(2), user: "luis" });
  expect(await messages()).toEqual([]);
  await w.backend([
    { id: spanId(1), parent: app(1) },
    { id: spanId(8), parent: app(2) },
  ]);
  expect(await messages()).toEqual(["mine"]);
});
