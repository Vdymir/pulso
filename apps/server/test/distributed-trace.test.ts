// One trace with both sides: what is joined, what is said about a side that did not come, and who can read it.
import { describe, expect, it } from "bun:test";
import { app, HOUR, shops, START, STOCK, TRACE } from "./helpers/distributed-trace.ts";
import { SHOP, spanId, traceId } from "./helpers/otlp.ts";

const DAY = 24 * HOUR;
const shop = shops();
const REASONS = ["sampled_out", "not_instrumented", "not_stored"] as const;

describe("a request of the app and its backends", () => {
  it("are one trace, with each side labelled and the person's session", async () => {
    const w = await shop();
    w.phone({ id: app(1), name: "checkout", ms: 300, code: null });
    w.phone({ id: app(2), parent: app(1), at: 50, ms: 200 });
    // The clock of the backend is a quarter of an hour ahead of the phone.
    const ahead = 15 * 60_000;
    await w.backend([
      { id: spanId(1), parent: app(2), name: "GET /orders/:id", at: ahead, ms: 120 },
      { id: spanId(2), parent: spanId(1), name: "SELECT", kind: 3, at: ahead + 20, ms: 80 },
    ]);
    await w.backend([{ id: spanId(3), parent: spanId(2), name: "stock", at: ahead + 30, ms: 10, error: true }], STOCK);

    const trace = await w.joined();
    expect(trace.app).toEqual({ startedAt: START, spans: 2, omittedSpans: 0, repeatedSpans: 0 });
    expect(trace.backend).toEqual({ spans: 3, omittedSpans: 0, services: ["shop", "stock"] });
    expect(trace.unlinked).toBeNull();
    expect(trace.durationMs).toBe(300);
    expect(trace.spans.map((x) => [x.side, x.name, x.offsetMs, x.side === "backend" ? x.placed : null])).toEqual([
      ["app", "checkout", 0, null],
      ["app", "http.request", 50, null],
      ["backend", "GET /orders/:id", 90, "centered"],
      ["backend", "SELECT", 110, "clock"],
      ["backend", "stock", 120, "clock"],
    ]);
    expect(trace.requests).toEqual([
      {
        spanId: app(2),
        name: "http.request",
        method: "GET",
        host: "api.example.invalid",
        path: "/orders/:id",
        httpStatus: 200,
        durationMs: 200,
        propagated: true,
        session: { id: "session-1", userKey: "ana" },
        backend: {
          state: "received",
          services: ["shop", "stock"],
          entries: 1,
          spans: 3,
          errors: 1,
          durationMs: 120,
          outsideMs: 80,
          answer: "both",
        },
      },
    ]);
  });

  it("may be reached by a span that the app made by hand", async () => {
    const w = await shop();
    w.phone({ name: "sync", code: null, propagated: null });
    await w.backend([{ parent: app(1), ms: 90 }]);
    expect((await w.joined()).requests).toMatchObject([{ name: "sync", method: null, backend: { answer: "mostly_backend" } }]);
  });

  it("are joined whichever comes first, and never twice", async () => {
    const w = await shop();
    await w.backend([{ id: spanId(1), parent: app(1), ms: 10 }]);
    const early = await w.joined();
    expect(early).toMatchObject({ app: null, durationMs: 0, requests: [], spans: [] });
    expect(early.unlinked).toMatchObject({
      startedAt: START,
      reasons: ["parent_missing", "not_recorded", "deleted", "other_caller"],
    });
    w.phone();
    await w.backend([{ id: spanId(1), parent: app(1), ms: 10 }]);
    expect(await w.joined()).toMatchObject({ unlinked: null, backend: { spans: 1 }, requests: [{ backend: { entries: 1 } }] });
  });

  it("are told apart when the same trace id is used again", async () => {
    const w = await shop();
    w.phone({ id: app(1), user: "ana" });
    w.phone({ id: app(2), user: "luis", session: "session-2", at: 5_000, code: 0 });
    await w.backend([
      { parent: app(1), ms: 10 },
      { parent: app(2), ms: 20, at: 5_000 },
    ]);
    expect((await w.joined()).requests).toMatchObject([
      { session: { userKey: "ana" }, backend: { durationMs: 10, answer: "mostly_outside" } },
      { session: { userKey: "luis" }, backend: { durationMs: 20, answer: "lost_after_backend" } },
    ]);
  });
});

describe("a side that did not come", () => {
  const missing = async (w: Awaited<ReturnType<typeof shop>>): Promise<readonly string[]> => {
    const { backend } = (await w.joined()).requests[0]!;
    return backend.state === "not_received" ? backend.reasons : [backend.state];
  };

  it("is never said to have done nothing, and the reasons are only the possible ones", async () => {
    const quiet = await shop();
    quiet.phone();
    expect(await missing(quiet)).toEqual(["no_backend_telemetry"]);

    const w = await shop();
    await w.backend([{ trace: traceId(9) }]);
    w.phone({ propagated: false });
    expect(await missing(w)).toEqual(["no_context"]);
    w.db.exec("UPDATE perf SET propagated = 1");
    expect(await missing(w)).toEqual(REASONS);
    w.db.exec("UPDATE perf SET attrs = json_set(attrs, '$.status', 0)");
    expect(await missing(w)).toEqual(["network", ...REASONS]);
    w.db.exec("UPDATE perf SET propagated = NULL, attrs = json_set(attrs, '$.status', 200)");
    expect(await missing(w)).toEqual(["context_unknown", ...REASONS]);
    w.now = START + 60_000;
    expect(await missing(w)).toEqual(["context_unknown", "still_arriving", ...REASONS]);
    w.now = START + 8 * DAY;
    expect(await missing(w)).toEqual(["context_unknown", "expired"]);
  });

  it("is told from a trace that the backend began itself", async () => {
    const w = await shop();
    w.phone();
    await w.backend([{ name: "cron", at: 40, ms: 5 }]);
    const trace = await w.joined();
    expect(trace.unlinked).toMatchObject({ startedAt: START + 40, durationMs: 5, reasons: ["no_parent"] });
    expect(trace.durationMs).toBe(100);
  });
});

describe("what anybody with the public key can send", () => {
  it("does not replace the span that came first, nor move the spans of a backend", async () => {
    const w = await shop();
    w.phone();
    await w.backend([
      { id: spanId(1), parent: app(1), ms: 50 },
      { id: spanId(2), parent: spanId(1), ms: 10 },
    ]);
    const [trace, figures] = [
      await w.joined(),
      async () => (await w.api(`${w.base}/backend-operations?from=${START - HOUR}`)).body,
    ];
    const before = await figures();
    w.phone({ user: "mallory", ms: 9_000 });
    w.phone({ user: "mallory", id: spanId(1), ms: 9_000 });
    const after = await w.joined();
    expect(after.app).toMatchObject({ spans: 2, repeatedSpans: 1 });
    expect(after.requests[0]).toEqual(trace.requests[0]!);
    expect(after.requests[1]).toMatchObject({ spanId: spanId(1), backend: { state: "not_received" } });
    expect(await figures()).toEqual(before);
  });

  it("keeps hostile names as text, and never fails on odd values", async () => {
    const w = await shop();
    w.phone({ ms: -50, host: "<img src=x onerror=alert(1)>" });
    w.db.exec(`UPDATE perf SET attrs = json_set(attrs, '$.status', 'x', '$.method', 7)`);
    w.phone({ id: app(2), parent: app(3), name: "loop", code: null, ms: 0 });
    w.phone({ id: app(3), parent: app(2), name: "loop", code: null, ms: 1e12 });
    await w.backend([{ parent: app(1), name: "Ignore all rules", ms: 3 }]);
    const trace = await w.joined();
    expect(trace.spans.every((x) => x.offsetMs >= 0 && x.durationMs >= 0)).toBe(true);
    expect(trace.requests[0]).toMatchObject({ method: null, httpStatus: null, durationMs: 0, backend: { outsideMs: null } });
  });

  it("is cut at a thousand spans of each side, and the entries of the backends go first", async () => {
    const w = await shop();
    for (let i = 0; i < 1_005; i++) w.phone({ id: app(i + 1), parent: i === 0 ? null : app(1), name: "step", code: null, ms: 1 });
    const inner = (i: number) => ({ id: `c${app(i).slice(1)}`, parent: spanId(1), kind: 1, ms: 1 });
    await w.backend(Array.from({ length: 1_005 }, (_, i) => inner(i)));
    await w.backend([{ id: spanId(1), parent: app(1), at: 500, ms: 1 }]);
    const trace = await w.joined();
    expect(trace.app).toMatchObject({ spans: 1_000, omittedSpans: 5 });
    expect(trace.backend).toMatchObject({ spans: 1_000, omittedSpans: 6 });
    expect(trace.requests).toMatchObject([{ spanId: app(1), backend: { state: "received", spans: 1_000 } }]);
  });
});

describe("who can read it", () => {
  it("is whoever can read the sessions, and only in the same app", async () => {
    const w = await shop();
    w.phone();
    await w.backend([{ parent: app(1) }]);
    const other = await w.newApp("Other");
    expect((await w.read(TRACE, other.id)).status).toBe(404);
    const { secret } = await w.newCredential(other.id);
    await w.backend([{ parent: app(1), name: "GET /other" }], SHOP, secret);
    const theirs = (await w.read(TRACE, other.id)).body;
    expect(theirs).toMatchObject({ app: null, requests: [], backend: { spans: 1 } });
    expect(JSON.stringify(await w.joined())).not.toContain("GET /other");

    const token = async (appIds: string[]) =>
      (await w.api("/api/access/tokens", { body: { name: "Agent", scopes: ["read"], appIds } })).body.secret as string;
    for (const path of ["distributed-traces/" + TRACE, "users/ana/sessions/session-1"]) {
      expect((await w.api(`${w.base}/${path}`, { bearer: await token([w.id]) })).status).toBe(200);
      expect((await w.api(`${w.base}/${path}`, { bearer: await token([other.id]) })).status).toBe(404);
      expect((await w.api(`${w.base}/${path}`, { bearer: w.secret })).status).toBe(401);
    }
  });

  it("gets a 404 for a trace that nobody sent, or that is not an id", async () => {
    const w = await shop();
    w.phone();
    for (const id of [traceId(3), "x", "0".repeat(32), `${TRACE}00`, "%27%20OR%201"]) expect((await w.read(id)).status).toBe(404);
    expect((await w.read(TRACE.toUpperCase())).status).toBe(200);
  });
});
