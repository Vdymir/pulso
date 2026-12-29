// Lists, traces and percentiles of what backends sent, how long it stays and what an app leaves when it goes.
import { afterEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { backendOperationsSchema, backendTraceSchema, backendTracesSchema } from "../src/backend-trace-schemas.ts";
import { HOUR, openWorld, request, SHOP, span, spanId, type SpanInput, START, traceId, type World } from "./helpers/otlp.ts";

const DAY = 24 * HOUR;
const open: World[] = [];
afterEach(() => {
  for (const { db } of open.splice(0)) db.close();
});
const ready = async () => {
  const w = openWorld();
  open.push(w);
  const { id } = await w.newApp();
  const { secret } = await w.newCredential(id);
  const base = `/api/apps/${id}`;
  const store = async (spans: SpanInput[], resource: Record<string, string> = SHOP) =>
    expect(await w.send(secret, request(spans.map(span), resource))).toMatchObject({ status: 200, rejected: null });
  const traces = async (query = "") => backendTracesSchema.parse((await w.api(`${base}/backend-traces?${query}`)).body);
  const operations = async (query = "") =>
    backendOperationsSchema.parse((await w.api(`${base}/backend-operations?${query}`)).body);
  const trace = async (id: string) => backendTraceSchema.parse((await w.api(`${base}/backend-traces/${id}`)).body);
  return Object.assign(w, { id, secret, base, store, traces, operations, trace });
};
const STOCK = { ...SHOP, "service.name": "stock" };

/** A request to the shop that calls the stock service, which fails. */
const storeTrace = async (w: Awaited<ReturnType<typeof ready>>) => {
  const trace = traceId(1);
  await w.store([
    { trace, id: spanId(1), name: "POST /orders", ms: 80 },
    { trace, id: spanId(2), parent: spanId(1), kind: 3, name: "GET", at: 10, ms: 30 },
  ]);
  await w.store([{ trace, id: spanId(3), parent: spanId(2), name: "GET /stock", at: 15, ms: 20.5, error: true }], STOCK);
};

describe("traces of backends", () => {
  it("are listed where they enter a service, once each, with what they went through", async () => {
    const w = await ready();
    await storeTrace(w);
    const { traces, onlyFrom } = await w.traces();
    expect(onlyFrom).toBeNull();
    expect(traces).toEqual([
      {
        traceId: traceId(1),
        spanId: spanId(3),
        service: "stock",
        environment: "production",
        operation: "GET /stock",
        kind: "server",
        startedAt: START + 15,
        durationMs: 20.5,
        error: true,
        spans: 3,
        errors: 1,
        services: ["shop", "stock"],
      },
    ]);
    expect((await w.traces("service=shop")).traces[0]).toMatchObject({ operation: "POST /orders", error: false, errors: 1 });
  });

  it("are found by service, environment, operation, duration, error and time", async () => {
    const w = await ready();
    const { secret } = await w.newCredential(w.id, { environment: "staging" });
    await w.store([
      { name: "GET /a", ms: 5 },
      { name: "GET /a", ms: 500, at: 1_000, error: true },
      { name: "GET /b", ms: 50, at: 2_000 },
      { name: "inside", ms: 900, kind: 1, parent: spanId(1), at: 2_000 },
    ]);
    await w.send(secret, request([span({ name: "GET /s", at: 3_000 })], { "service.name": "shop" }));
    const found = async (query: string) =>
      (await w.traces(query)).traces.map((t) => `${t.environment} ${t.operation} ${t.durationMs}`);
    expect(await found("")).toEqual([
      "staging GET /s 10",
      "production GET /b 50",
      "production GET /a 500",
      "production GET /a 5",
    ]);
    expect(await found("sort=slow&environment=production")).toEqual([
      "production GET /a 500",
      "production GET /b 50",
      "production GET /a 5",
    ]);
    expect(await found("operation=GET%20%2Fa&minMs=6")).toEqual(["production GET /a 500"]);
    expect(await found("errors=1")).toEqual(["production GET /a 500"]);
    expect(await found(`from=${START + 1_500}&to=${START + 2_500}`)).toEqual(["production GET /b 50"]);
    expect(await found("service=missing")).toEqual([]);
    for (const wrong of ["errors=yes", "minMs=-1", "sort=name", "other=1", "from=x"])
      expect((await w.api(`${w.base}/backend-traces?${wrong}`)).status, wrong).toBe(400);
  });

  it("do not hide the others when one has many spans", async () => {
    const w = await ready();
    await w.store(Array.from({ length: 300 }, (_, i) => ({ trace: traceId(7), name: "GET /loop", at: 1_000 + i })));
    await w.store([{ name: "GET /quiet" }]);
    expect((await w.traces()).traces.map((t) => t.operation)).toEqual(["GET /loop", "GET /quiet"]);
  });

  it("have their spans in order, with what is missing", async () => {
    const w = await ready();
    await storeTrace(w);
    const trace = await w.trace(traceId(1).toUpperCase());
    expect(trace).toMatchObject({ traceId: traceId(1), startedAt: START, durationMs: 80, omittedSpans: 0, missingParents: 0 });
    expect(trace.spans.map((s) => [s.service, s.name, s.offsetMs, s.durationMs, s.status, s.parentSpanId])).toEqual([
      ["shop", "POST /orders", 0, 80, null, null],
      ["shop", "GET", 10, 30, null, spanId(1)],
      ["stock", "GET /stock", 15, 20.5, "error", spanId(2)],
    ]);
    await w.store(
      Array.from({ length: 1_010 }, (_, i) => ({ trace: traceId(9), id: spanId(100 + i), parent: spanId(99), kind: 1, at: i })),
    );
    const large = await w.trace(traceId(9));
    expect([large.spans.length, large.omittedSpans, large.missingParents]).toEqual([1_000, 10, 1_000]);
  });

  it("belong to one app, also when two have the same trace", async () => {
    const w = await ready();
    await storeTrace(w);
    const other = await w.newApp("Other");
    const { secret } = await w.newCredential(other.id);
    const path = `/api/apps/${other.id}/backend-traces/${traceId(1)}`;
    expect((await w.api(path)).status).toBe(404);
    await w.send(secret, request([span({ trace: traceId(1), id: spanId(1), name: "mine" })]));
    expect((await w.api(path)).body.spans.map((s: { name: string }) => s.name)).toEqual(["mine"]);
    expect((await w.trace(traceId(1))).spans).toHaveLength(3);
    for (const wrong of ["x", "0".repeat(31), "%27"]) expect((await w.api(`${w.base}/backend-traces/${wrong}`)).status).toBe(404);
  });
});

describe("operations of backends", () => {
  it("say how long they take, and that nothing is known about the sampling", async () => {
    const w = await ready();
    await w.store(Array.from({ length: 100 }, (_, i) => ({ name: "GET /a", ms: i + 1, error: i < 3 })));
    await w.store([{ name: "inside", kind: 1, parent: spanId(1) }]);
    const { operations, omittedOperations } = await w.operations();
    expect(omittedOperations).toBe(0);
    expect(operations).toEqual([
      {
        service: "shop",
        environment: "production",
        operation: "GET /a",
        kind: "server",
        received: 100,
        errors: 3,
        estimated: null,
        sampling: "unknown",
        p50: 50.5,
        p95: 95.05,
        p99: 99.01,
      },
    ]);
  });

  it("only estimate what happened when every span says its rate", async () => {
    const w = await ready();
    const kept = "f".repeat(32);
    const part = (n: number, state: string, ms: number, name = "GET /a"): SpanInput[] =>
      Array.from({ length: n }, () => ({ trace: kept, name, state, ms }));
    // 90 fast requests of which one in ten was kept, and 10 slow ones that were all kept.
    await w.store([...part(9, "ot=th:e6666666666666", 10), ...part(10, "ot=th:0", 1_000), ...part(3, "ot=th:0", 5, "GET /all")]);
    const read = async () => Object.fromEntries((await w.operations()).operations.map((o) => [o.operation, o]));
    const { "GET /a": sampled, "GET /all": all } = await read();
    expect(sampled).toMatchObject({ received: 19, estimated: 100, sampling: "sampled", p50: 10, p95: 1_000 });
    expect(all).toMatchObject({ received: 3, estimated: 3, sampling: "none", p50: 5 });
    await w.store(part(1, "", 10));
    expect((await read())["GET /a"]).toMatchObject({ received: 20, estimated: null, sampling: "unknown", p50: 505 });
  });
});

describe("how long spans stay", () => {
  it("is some days from when they came, and the space is free again", async () => {
    const w = await ready();
    await w.store([{ name: "GET /old", at: -5 * DAY }]);
    w.now += 3 * DAY;
    await w.store([{ name: "GET /new", at: 3 * DAY }]);
    const sweep = () => Effect.runPromise(w.app.pruneTelemetry);
    expect(await sweep()).toBe(0);
    w.now += 4 * DAY + 1;
    expect(await sweep()).toBe(1);
    expect(w.rows().map((r) => r.name)).toEqual(["GET /new"]);
    w.now += 7 * DAY;
    expect(await sweep()).toBe(1);
    for (const table of ["backend_spans", "backend_operations", "backend_sources"])
      expect(w.telemetryDb.prepare(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({ n: 0 });
    const { storage } = (await w.api(`${w.base}/backend-telemetry`)).body;
    expect(storage).toMatchObject({ bytes: 0, serverBytes: 0 });
  });

  it("deletes a lot a little at a time", async () => {
    const w = await ready();
    await w.store(Array.from({ length: 2_500 }, () => ({})));
    w.now += 8 * DAY;
    expect(await Effect.runPromise(w.app.pruneTelemetry)).toBe(2_500);
  });

  it("ends with the app, and only with that one", async () => {
    const w = await ready();
    await storeTrace(w);
    const other = await w.newApp("Other");
    const { secret } = await w.newCredential(other.id);
    await w.send(secret, request([span({ trace: traceId(1), id: spanId(1), name: "GET /mine" })]));
    expect((await w.api(w.base, { method: "DELETE" })).status).toBe(204);
    expect(w.rows().map((r) => r.name)).toEqual(["GET /mine"]);
    // Nothing without its source either.
    expect(w.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_spans").get()).toEqual({ n: 1 });
    expect(w.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_operations").get()).toEqual({ n: 1 });
    expect((await w.send(w.secret, request([span()]))).status).toBe(401);
  });
});

it("leaves the performance of the app as it was", async () => {
  const w = await ready();
  const key = (w.db.prepare("SELECT public_key k FROM apps WHERE id = ?").get(w.id) as { k: string }).k;
  const events = Array.from({ length: 20 }, (_, i) => ({
    id: `p${i}`,
    kind: "perf",
    ts: START + i,
    name: "http.request",
    value: 100 + i,
    unit: "ms",
    traceId: traceId(1),
    spanId: spanId(500 + i),
    anonymousId: "a",
  }));
  const sent = await w.app.request(`/v1/ingest?key=${key}`, { method: "POST", body: JSON.stringify({ events }) });
  expect(await sent.json()).toMatchObject({ accepted: 20 });
  const paths = ["performance", "traces", `traces/${traceId(1)}`, "overview", "events"];
  const read = () => Promise.all(paths.map(async (p) => (await w.api(`${w.base}/${p}`)).body as unknown));
  const before = await read();
  await storeTrace(w);
  await w.store(Array.from({ length: 200 }, () => ({ ms: 9_000 })));
  // The trace only says that a backend has it too. No figure changes.
  expect(await read()).toEqual(before.map((body, i) => (i === 2 ? { ...(body as object), joined: true } : body)));
});
