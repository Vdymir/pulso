// POST /v1/traces: what it takes, what it refuses, and that senders know what to do next.
import { describe, expect, it } from "bun:test";
import { gzipSync } from "node:zlib";
import { DEFAULT_BACKEND } from "../src/backend-limits.ts";
import { BACKEND_LIMITS } from "../src/backend-trace-schemas.ts";
import { ADMIN, HOUR, request, SHOP, span, spanId, traceId, worlds } from "./helpers/otlp.ts";

const { ready } = worlds();
const spans = (n: number) => Array.from({ length: n }, () => span());
const official = (name: string) => Bun.file(new URL(`./fixtures/otlp/${name}.bin`, import.meta.url)).bytes();

describe("OTLP reception", () => {
  it("stores what official senders send, whichever way it comes", async () => {
    const w = await ready();
    const sdk = await official("node-sdk");
    // The Node SDK does not say how long its body is.
    const chunks = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(sdk.slice(0, 700));
        controller.enqueue(sdk.slice(700));
        controller.close();
      },
    });
    const first = await w.send(w.secret, chunks);
    expect(first).toMatchObject({ status: 200, rejected: null, message: null });
    expect(first.headers.get("content-type")).toBe("application/x-protobuf");
    expect(await w.send(w.secret, await official("collector"), { gzip: true })).toMatchObject({ status: 200, rejected: null });
    const rows = w.rows();
    expect(rows.map((r) => r.name)).toEqual([
      "SELECT orders",
      "render",
      "GET /orders/:id",
      "SELECT orders",
      "render",
      "GET /orders/:id",
    ]);
    expect(rows.every((r) => r.service === "shop" && r.environment === "production" && r.version === "1.2.3")).toBe(true);
    expect(rows.map((r) => r.weight)).toEqual([null, null, null, 1, 1, 1]);
    // Nothing that a person or a secret could be found by.
    const everything = JSON.stringify([rows, w.telemetryDb.prepare("SELECT * FROM backend_operations").all()]);
    for (const secret of ["ana", "s3cret", "203.0.113.9", "email", "no row", "/orders/42", "fixture.mjs"])
      expect(everything).not.toContain(secret);
  });

  it("takes an empty request, and says when the last spans came", async () => {
    const w = await ready();
    expect(await w.send(w.secret, new Uint8Array())).toMatchObject({ status: 200, rejected: null });
    expect(await w.telemetry()).toMatchObject({ lastAcceptedAt: null, week: { requests: 1, accepted: 0 } });
    w.now += 1_000;
    await w.send(w.secret, request(spans(3)));
    expect(await w.telemetry()).toMatchObject({
      lastAcceptedAt: w.now,
      lastProblemAt: null,
      credentials: 1,
      week: { requests: 2, accepted: 3, repeated: 0, rejected: {}, refused: {} },
      storage: { state: "ok" },
      sources: [{ service: "shop", environment: "production", serviceId: null, spans: 3 }],
    });
  });

  it("refuses other credentials before it reads anything, and does nothing without one", async () => {
    const w = await ready();
    const other = await w.newCredential((await w.newApp("Other")).id);
    const before = w.db.prepare("SELECT COUNT(*) n FROM backend_intake").get();
    // A body that would fail if somebody read it.
    const unread = new ReadableStream<Uint8Array>({ pull: () => Promise.reject(new Error("it was read")) });
    for (const secret of [null, ADMIN, w.publicKey, "otlp_wrong", `otlp_${"x".repeat(43)}`, `${w.secret}x`]) {
      const answer = await w.send(secret, unread);
      expect(answer.status).toBe(401);
      expect(answer.message).toContain("Bearer otlp_");
    }
    expect(w.db.prepare("SELECT COUNT(*) n FROM backend_intake").get()).toEqual(before!);
    // It opens nothing else.
    for (const path of ["/api/apps", `/api/apps/${w.id}/backend-telemetry`, `/api/apps/${w.id}/overview`])
      expect((await w.api(path, { bearer: w.secret })).status).toBe(401);
    expect((await w.app.request(`/v1/ingest?key=${w.secret}`, { method: "POST", body: '{"events":[]}' })).status).toBe(401);
    // Each credential writes in its own app.
    await w.send(other.secret, request(spans(1)));
    expect((await w.telemetry()).sources).toEqual([]);
  });

  it("is not for browsers", async () => {
    const w = await ready();
    const headers = { origin: "https://example.invalid", "access-control-request-method": "POST" };
    const preflight = await w.app.request("/v1/traces", { method: "OPTIONS", headers });
    const answer = await w.send(w.secret, request(spans(1)), { headers: { origin: "https://example.invalid" } });
    for (const h of [preflight.headers, answer.headers])
      expect([...h.keys()].filter((name) => name.startsWith("access-control"))).toEqual([]);
    expect(preflight.status).toBe(405);
    // The others go on as before.
    const ingest = await w.app.request("/v1/ingest", { method: "OPTIONS", headers });
    expect(ingest.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("answers 403, which nobody retries, when the operator turned it off", async () => {
    const w = await ready({ backend: { ...DEFAULT_BACKEND, enabled: false } });
    expect(await w.send(w.secret, request(spans(1)))).toMatchObject({ status: 403 });
    expect((await w.telemetry()).enabled).toBe(false);
  });

  it("explains which format and compression it takes", async () => {
    const w = await ready();
    const json = await w.send(w.secret, new Uint8Array(2), { headers: { "content-type": "application/json" } });
    expect(json.status).toBe(415);
    expect(json.message).toContain("OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf");
    const zstd = await w.send(w.secret, new Uint8Array(2), { headers: { "content-encoding": "zstd" } });
    expect(zstd.status).toBe(415);
    const typed = { "content-type": "Application/X-Protobuf; charset=x", "content-encoding": "identity" };
    expect(await w.send(w.secret, request(spans(1)), { headers: typed })).toMatchObject({ status: 200 });
    expect((await w.telemetry()).week.refused).toEqual({ unsupported: 2 });
  });

  it("answers 400 to a body that it cannot read, and stores nothing of it", async () => {
    const w = await ready();
    const good = request(spans(3));
    expect((await w.send(w.secret, good.slice(0, -4))).status).toBe(400);
    expect((await w.send(w.secret, good, { headers: { "content-encoding": "gzip" } })).status).toBe(400);
    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(good.slice(0, 20));
        controller.error(new Error("gone"));
      },
    });
    expect((await w.send(w.secret, cut)).status).toBe(400);
    expect(w.rows()).toEqual([]);
    const { week, lastProblemAt } = await w.telemetry();
    expect(week.refused).toEqual({ malformed: 3 });
    expect(lastProblemAt).toBe(w.now);
  });

  it("stops a body that is too large while it arrives, with and without its length", async () => {
    const w = await ready();
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1_048_576;
        controller.enqueue(new Uint8Array(1_048_576));
      },
    });
    const answer = await w.send(w.secret, endless);
    expect(answer.status).toBe(413);
    expect(answer.message).toContain("8 MiB");
    expect(sent).toBeLessThanOrEqual(BACKEND_LIMITS.bodyBytes + 3 * 1_048_576);
    expect((await w.send(w.secret, new Uint8Array(BACKEND_LIMITS.bodyBytes + 1))).status).toBe(413);
  });

  it("stops a small body that grows too much when it is decompressed", async () => {
    const w = await ready();
    const bomb = gzipSync(new Uint8Array(40 * 1_048_576));
    expect(bomb.length).toBeLessThan(100_000);
    const answer = await w.send(w.secret, bomb, { headers: { "content-encoding": "gzip" } });
    expect(answer.status).toBe(413);
    expect(answer.message).toContain("16 MiB once decompressed");
    expect((await w.telemetry()).week.refused).toEqual({ too_large: 1 });
  });
});

describe("spans that come again, late or wrong", () => {
  it("counts each span once, however many times and in whichever order it comes", async () => {
    const w = await ready();
    const parent = span({ trace: traceId(1), id: spanId(1), at: 0, ms: 50 });
    const child = span({ trace: traceId(1), id: spanId(2), parent: spanId(1), at: 10, kind: 1 });
    expect((await w.send(w.secret, request([child]))).status).toBe(200);
    const trace = async () => (await w.api(`/api/apps/${w.id}/backend-traces/${traceId(1)}`)).body;
    expect(await trace()).toMatchObject({ missingParents: 1, spans: [{ spanId: spanId(2) }] });
    expect((await w.send(w.secret, request([parent, child, parent]))).rejected).toBeNull();
    expect(await trace()).toMatchObject({ missingParents: 0, durationMs: 50 });
    expect(w.rows()).toHaveLength(2);
    expect((await w.telemetry()).week).toMatchObject({ requests: 2, accepted: 4, repeated: 2 });
    expect((await w.telemetry()).sources[0]!.spans).toBe(2);
  });

  it("stores the good spans of a request and says why the others are not", async () => {
    const w = await ready();
    const day = 24 * HOUR;
    const answer = await w.send(
      w.secret,
      request([
        span({ name: "good" }),
        span({ name: "a little ahead", at: HOUR + 30 * 60_000 }),
        span({ name: "late", at: -6 * day }),
        span({ at: -7 * day }),
        span({ at: 3 * HOUR }),
        span({ endNano: 1n }),
        span({ id: "00".repeat(8) }),
      ]),
    );
    expect(answer).toMatchObject({ status: 200, rejected: 4 });
    for (const reason of ["too_old", "in_future", "invalid_time", "invalid_id"])
      expect(answer.message).toContain(`1 (${reason})`);
    expect(w.rows().map((r) => r.name)).toEqual(["good", "a little ahead", "late"]);
    const { week, lastProblemAt } = await w.telemetry();
    expect(week).toMatchObject({ accepted: 3, rejected: { too_old: 1, in_future: 1, invalid_time: 1, invalid_id: 1 } });
    expect(lastProblemAt).toBe(w.now);
  });

  it("does not take the spans over the ones that a request may have", async () => {
    const w = await ready({ backend: { ...DEFAULT_BACKEND, megabytes: 10 } });
    // All the same, so that storing them is not what is measured.
    const same = span({ trace: traceId(1), id: spanId(1) });
    const answer = await w.send(w.secret, request(Array.from({ length: 20_002 }, () => same)), { gzip: true });
    expect(answer).toMatchObject({ status: 200, rejected: 2 });
    expect(answer.message).toContain("too_many_spans");
  });
});

describe("whose spans they are", () => {
  const named = (resource: Record<string, string>) => request(spans(1), resource);
  const env = "deployment.environment.name";

  it("takes the services of its environment, and says no to the others", async () => {
    const w = await ready();
    expect((await w.send(w.secret, named({ ...SHOP, "service.name": "stock" }))).rejected).toBeNull();
    // The name that came before, and the one of the credential when nothing says it.
    expect(
      (await w.send(w.secret, named({ "service.name": "old", "deployment.environment": "production" }))).rejected,
    ).toBeNull();
    expect((await w.send(w.secret, named({ "service.name": "silent" }))).rejected).toBeNull();
    expect((await w.send(w.secret, named({ "service.name": "unknown_service:node" }))).rejected).toBeNull();
    const refused = async (resource: Record<string, string>) => (await w.send(w.secret, named(resource))).message;
    expect(await refused({ ...SHOP, [env]: "staging" })).toContain("other_environment");
    // The current name wins over the old one.
    expect(await refused({ ...SHOP, [env]: "staging", "deployment.environment": "production" })).toContain("other_environment");
    expect(await refused({ [env]: "production" })).toContain("no_service");
    expect(await refused({ "service.name": "<b>[x]</b>" })).toContain("invalid_service");
    expect(w.rows().map((r) => r.service)).toEqual(["stock", "old", "silent", "unknown_service:node"]);
  });

  it("only takes the service of a credential that has one, and names what came without a name", async () => {
    const w = await ready({}, { service: "shop" });
    expect((await w.send(w.secret, named(SHOP))).rejected).toBeNull();
    expect((await w.send(w.secret, named({}))).rejected).toBeNull();
    expect((await w.send(w.secret, named({ "service.name": "unknown_service:node" }))).rejected).toBeNull();
    const other = await w.send(w.secret, named({ "service.name": "evil <script>" }));
    expect(other.message).toContain("(shop)");
    expect(other.message).not.toContain("script");
    expect(w.rows().map((r) => r.service)).toEqual(["shop", "shop", "shop"]);
  });

  it("links to the service that somebody added, and never adds one", async () => {
    const w = await ready();
    await w.send(w.secret, named(SHOP));
    expect((await w.telemetry()).sources[0]!.serviceId).toBeNull();
    expect((w.db.prepare("SELECT COUNT(*) n FROM services").get() as { n: number }).n).toBe(0);
    const made = await w.api(`/api/apps/${w.id}/services`, { body: { environment: "production", name: "shop" } });
    expect(made.status).toBe(201);
    expect((await w.telemetry()).sources[0]!.serviceId).toBe(made.body.id ?? made.body.service?.id);
  });

  it("bounds the services of an app and the operations of a service", async () => {
    const w = await ready();
    const groups = Array.from({ length: BACKEND_LIMITS.sourcesPerApp + 3 }, (_, i) =>
      request([span({ kind: 1 })], { ...SHOP, "service.name": `s${i}` }),
    );
    const answer = await w.send(w.secret, new Uint8Array(Buffer.concat(groups)));
    expect(answer).toMatchObject({ rejected: 3 });
    expect(answer.message).toContain("too_many_services");
    const letters = (n: number) => String.fromCharCode(97 + (n % 26), 97 + (Math.floor(n / 26) % 26), 97 + Math.floor(n / 676));
    const names = Array.from({ length: BACKEND_LIMITS.operationsPerSource + 50 }, (_, i) => span({ name: `job ${letters(i)}` }));
    await w.send(w.secret, request(names, { ...SHOP, "service.name": "s0" }));
    const count = w.telemetryDb.prepare(
      "SELECT COUNT(*) n FROM backend_spans s JOIN backend_operations o ON o.id = operation_id WHERE name = ?",
    );
    expect((count.get("(other operations)") as { n: number }).n).toBeGreaterThanOrEqual(50);
    const source = (await w.telemetry()).sources.find((s) => s.service === "s0")!;
    expect(source.operations).toBeLessThanOrEqual(BACKEND_LIMITS.operationsPerSource + 1);
  });
});
