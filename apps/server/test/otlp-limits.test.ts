// POST /v1/traces: the limits that keep one sender from taking the server from the others.
import { describe, expect, it } from "bun:test";
import { DEFAULT_BACKEND } from "../src/backend-limits.ts";
import { BACKEND_LIMITS } from "../src/backend-trace-schemas.ts";
import { message, request, span, START, worlds } from "./helpers/otlp.ts";

const { ready } = worlds();
const spans = (n: number) => Array.from({ length: n }, () => span());
const small = { backend: { ...DEFAULT_BACKEND, spansPerMinute: 1_000 } };

describe("limits", () => {
  it("asks a credential that sends too much to wait, and lets it send again later", async () => {
    const w = await ready(small);
    // A quarter of 1,000 for each credential. The request that goes over it still gets in.
    expect((await w.send(w.secret, request(spans(400)))).status).toBe(200);
    const wait = await w.send(w.secret, request(spans(1)));
    expect(wait.status).toBe(429);
    const seconds = Number(wait.headers.get("retry-after"));
    expect(seconds).toBeGreaterThanOrEqual(36);
    expect(seconds).toBeLessThanOrEqual(43);
    // Another one of the app is not stopped by it, and the apps never are.
    const second = await w.newCredential(w.id);
    expect((await w.send(second.secret, request(spans(1)))).status).toBe(200);
    const ingest = await w.app.request(`/v1/ingest?key=${w.publicKey}`, { method: "POST", body: '{"events":[]}' });
    expect(ingest.status).toBe(200);
    w.now += seconds * 1_000;
    expect((await w.send(w.secret, request(spans(1)))).status).toBe(200);
    expect((await w.telemetry()).week.refused).toEqual({ rate_limited: 1 });
  });

  it("leaves half of the server for the other apps", async () => {
    const w = await ready(small);
    const others = await Promise.all([w.newCredential(w.id), w.newCredential(w.id)]);
    for (const secret of [w.secret, others[0].secret]) await w.send(secret, request(spans(260)));
    expect((await w.send(others[1].secret, request(spans(1)))).status).toBe(429);
    const elsewhere = await w.newCredential((await w.newApp("Other")).id);
    expect((await w.send(elsewhere.secret, request(spans(1)))).status).toBe(200);
  });

  it("counts large requests without spans too", async () => {
    const w = await ready(small);
    expect((await w.send(w.secret, message(9, new Uint8Array(1_000_000)), { gzip: true })).status).toBe(200);
    expect((await w.send(w.secret, request(spans(1)))).status).toBe(429);
  });

  it("answers 503 when a credential has too many requests at the same time, and frees their places", async () => {
    const w = await ready();
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const slow = () => new ReadableStream<Uint8Array>({ start: (c) => void controllers.push(c) });
    const waiting = Array.from({ length: BACKEND_LIMITS.requestsPerCredential }, () => w.send(w.secret, slow()));
    await Bun.sleep(5);
    const busy = await w.send(w.secret, request(spans(1)));
    expect(busy.status).toBe(503);
    expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
    for (const c of controllers) c.close();
    expect((await Promise.all(waiting)).map((a) => a.status)).toEqual([200, 200, 200, 200]);
    expect((await w.send(w.secret, request(spans(1)))).status).toBe(200);
    expect((await w.telemetry()).week.refused).toEqual({ busy: 1 });
  });

  it("answers 503 when the database fails, and takes the same spans later", async () => {
    const w = await ready();
    const body = request(spans(2));
    w.telemetryDb.exec("CREATE TRIGGER broken BEFORE INSERT ON backend_spans BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const failed = await w.send(w.secret, body);
    expect(failed).toMatchObject({ status: 503, message: "Pulso could not store the spans" });
    expect(failed.headers.get("retry-after")).toBe("30");
    w.telemetryDb.exec("DROP TRIGGER broken");
    expect((await w.send(w.secret, body)).status).toBe(200);
    expect(w.rows()).toHaveLength(2);
    expect((await w.telemetry()).week.refused).toEqual({ failed: 1 });
  });

  it("answers the apps between two parts of a large batch", async () => {
    const w = await ready();
    const large = w.send(w.secret, request(spans(3_000)));
    let done = false;
    void large.then(() => (done = true));
    let between = 0;
    while (!done) {
      // Requests in a test do not come from the network, so they have to give way by themselves.
      await new Promise((resolve) => setImmediate(resolve));
      const body = JSON.stringify({ events: [{ id: `e${between}`, kind: "track", name: "x", ts: START, anonymousId: "a" }] });
      expect((await w.app.request(`/v1/ingest?key=${w.publicKey}`, { method: "POST", body })).status).toBe(200);
      between++;
    }
    expect((await large).status).toBe(200);
    expect(between).toBeGreaterThan(2);
  });

  it("stops at the space that it may use, says so without asking to retry, and goes on when some expires", async () => {
    const w = await ready();
    await w.send(w.secret, request(spans(5)));
    const setBytes = (share: number) =>
      w.telemetryDb
        .prepare("UPDATE backend_sources SET bytes = ?")
        .run(Math.round(share * DEFAULT_BACKEND.megabytes * 1_000_000));
    setBytes(0.85);
    expect((await w.telemetry()).storage.state).toBe("nearly_full");
    setBytes(1);
    const full = await w.send(w.secret, request(spans(2)));
    expect(full).toMatchObject({ status: 200, rejected: 2 });
    expect(full.message).toContain("storage_full");
    expect((await w.telemetry()).storage.state).toBe("full");
    // With another app that also sends, half is for each.
    setBytes(0.6);
    expect((await w.telemetry()).storage.state).toBe("ok");
    const other = await w.newCredential((await w.newApp("Other")).id);
    expect((await w.telemetry()).storage.state).toBe("full");
    expect((await w.send(other.secret, request(spans(1)))).rejected).toBeNull();
    expect((await w.send(w.secret, request(spans(1)))).rejected).toBe(1);
  });
});
