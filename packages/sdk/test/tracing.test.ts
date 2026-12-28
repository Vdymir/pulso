import { afterEach, describe, expect, it, vi } from "bun:test";
import { createPulso } from "../src/index.js";
import { instrumentFetch } from "../src/perf.js";
import { allowsPropagation, formatTraceparent, hexId, parseTraceparent } from "../src/trace.js";
import { fakeServer, options } from "./helpers.js";

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/;
const clients: ReturnType<typeof createPulso>[] = [];
const make = (o: Parameters<typeof createPulso>[0]) => {
  const c = createPulso(o);
  clients.push(c);
  return c;
};
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});
const spans = (server: ReturnType<typeof fakeServer>) => server.events().filter((e: any) => e.kind === "perf");

describe("trace context helpers", () => {
  it("formats and parses W3C traceparent headers", () => {
    const id = hexId(16);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(hexId(8)).toMatch(/^[0-9a-f]{16}$/);
    const header = formatTraceparent({ traceId: id, spanId: "00f067aa0ba902b7", sampled: true });
    expect(header).toBe(`00-${id}-00f067aa0ba902b7-01`);
    expect(parseTraceparent(header)).toEqual({ traceId: id, spanId: "00f067aa0ba902b7", sampled: true });
    for (const bad of ["", "00-abc-def-01", `00-${"0".repeat(32)}-00f067aa0ba902b7-01`, `00-${id}-${"0".repeat(16)}-01`])
      expect(parseTraceparent(bad)).toBeNull();
  });

  it("propagates only to listed origins", () => {
    const targets = ["https://api.example.invalid", /^https:\/\/[a-z]+\.trusted\.invalid$/];
    expect(allowsPropagation(targets, "https://api.example.invalid/orders?id=1")).toBe(true);
    expect(allowsPropagation(targets, "https://eu.trusted.invalid/x")).toBe(true);
    expect(allowsPropagation(targets, "https://api.example.invalid:8443/orders")).toBe(false);
    expect(allowsPropagation(targets, "http://api.example.invalid/orders")).toBe(false);
    expect(allowsPropagation(targets, "https://api.example.invalid.evil.invalid/")).toBe(false);
    expect(allowsPropagation(targets, "/relative")).toBe(false);
    expect(allowsPropagation([], "https://api.example.invalid")).toBe(false);
    expect(allowsPropagation(undefined, "https://api.example.invalid")).toBe(false);
  });
});

describe("spans", () => {
  it("links children to their parent in one trace and marks failures", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch }));
    const root = c.beginSpan("checkout", { step: "pay" });
    expect(root.traceparent).toMatch(TRACEPARENT);
    const child = root.child("db.query");
    expect(child.traceId).toBe(root.traceId);
    child.end({}, "error");
    root.end();
    root.end();
    const remote = c.startSpan("from.webview", undefined, `00-${"a".repeat(32)}-${"b".repeat(16)}-01`);
    remote.end();
    await expect(c.measure("fails", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await c.flush();
    const [db, checkout, fromWebview, fails] = spans(server);
    expect(checkout).toMatchObject({ name: "checkout", traceId: root.traceId, spanId: root.spanId, status: "ok" });
    expect(checkout.parentSpanId).toBeUndefined();
    expect(checkout.attrs).toEqual({ step: "pay" });
    expect(db).toMatchObject({ name: "db.query", traceId: root.traceId, parentSpanId: root.spanId, status: "error" });
    expect(fromWebview).toMatchObject({ traceId: "a".repeat(32), parentSpanId: "b".repeat(16) });
    expect(fails).toMatchObject({ name: "fails", status: "error", attrs: { ok: false } });
    expect(spans(server)).toHaveLength(4);
  });

  it("records traced cold starts and screen loads with normalized routes", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch }));
    c.markAppReady({ startedAt: Date.now() - 500 });
    const screen = c.startScreenLoad("/orders/123?token=private");
    screen.child("orders.fetch").end();
    screen.end();
    c.startScreenLoad("Hidden").end();
    await c.flush();
    const events = spans(server);
    const start = events.find((e: any) => e.name === "app.start");
    expect(start).toMatchObject({ attrs: { source: "custom", type: "cold" }, status: "ok" });
    expect(start.traceId).toMatch(/^[0-9a-f]{32}$/);
    const load = events.find((e: any) => e.name === "screen.load");
    expect(load.attrs).toEqual({ screen: "/orders/[id]" });
    expect(events.find((e: any) => e.name === "orders.fetch").parentSpanId).toBe(load.spanId);
    expect(JSON.stringify(events)).not.toContain("private");
  });

  it("samples whole traces and respects consent and close", async () => {
    const server = fakeServer();
    const none = make(options({ fetch: server.fetch, performance: { sampleRate: 0, webVitals: false } }));
    const root = none.beginSpan("dropped");
    expect(root.traceparent.endsWith("-00")).toBe(true);
    root.child("also.dropped").end();
    root.end();
    await none.flush();
    expect(spans(server)).toEqual([]);

    const c = make(options({ fetch: server.fetch, consent: { performance: false } }));
    c.beginSpan("no.consent").end();
    c.markAppReady();
    expect(c.startRequest("GET", "https://api.example.invalid/x").headers).toEqual({});
    c.setConsent({ performance: true });
    const late = c.beginSpan("after.close");
    c.close();
    late.end();
    expect(c.startRequest("GET", "https://api.example.invalid/x").headers).toEqual({});
    expect(spans(server)).toEqual([]);
  });

  it("returns inert spans from a disabled client", () => {
    const c = createPulso({ publicKey: null, endpoint: null });
    const s = c.beginSpan("x");
    expect([s.traceId, s.spanId, s.traceparent, s.end()]).toEqual(["", "", "", 0]);
    expect(c.startRequest("GET", "https://api.example.invalid").headers).toEqual({});
    expect(c.startScreenLoad("Home").child("y").end()).toBe(0);
  });
});

describe("network requests", () => {
  it("records manual requests without queries and only propagates to allowed origins", async () => {
    const server = fakeServer();
    const c = make(
      options({
        fetch: server.fetch,
        performance: { tracePropagationTargets: ["https://api.example.invalid"], webVitals: false },
      }),
    );
    const screen = c.startScreenLoad("Orders");
    const allowed = c.startRequest("post", "https://api.example.invalid/orders/12345?email=a@b.invalid#x", screen);
    expect(Object.keys(allowed.headers)).toEqual(["traceparent"]);
    expect(allowed.headers.traceparent).toBe(allowed.traceparent);
    expect(parseTraceparent(allowed.traceparent)?.traceId).toBe(screen.traceId);
    allowed.end(503);
    const other = c.startRequest("GET", "https://cdn.other.invalid/a.png");
    expect(other.headers).toEqual({});
    other.end(200);
    screen.end();
    await c.flush();
    const [post, get] = spans(server).filter((e: any) => e.name === "http.request");
    expect(post).toMatchObject({
      attrs: { method: "POST", host: "api.example.invalid", path: "/orders/:id", status: 503 },
      status: "error",
      parentSpanId: screen.spanId,
    });
    expect(get).toMatchObject({ attrs: { status: 200 }, status: "ok" });
    expect(JSON.stringify(server.events())).not.toContain("a@b.invalid");
  });

  it("adds traceparent to instrumented fetch calls without touching other headers", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const g = globalThis as { fetch: typeof fetch };
    const original = g.fetch;
    g.fetch = (async (input: string, init?: RequestInit) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response("{}", { status: input.includes("missing") ? 404 : 200 });
    }) as typeof fetch;
    const results: number[] = [];
    const stop = instrumentFetch(
      "https://pulso.test",
      (info) => results.push(info.status),
      (method, url) =>
        url.includes("api.example.invalid")
          ? { headers: { traceparent: `00-${"c".repeat(32)}-${"d".repeat(16)}-01` }, end: (s) => results.push(-s) }
          : undefined,
    );
    try {
      await fetch("https://api.example.invalid/a", { headers: { authorization: "Bearer app-owned" } });
      await fetch("https://api.example.invalid/b", { headers: { traceparent: "00-app-chosen" } });
      await fetch("https://other.invalid/missing");
      await fetch("https://pulso.test/v1/ingest");
    } finally {
      stop();
      g.fetch = original;
    }
    expect(seen[0]?.headers.get("traceparent")).toBe(`00-${"c".repeat(32)}-${"d".repeat(16)}-01`);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer app-owned");
    expect(seen[1]?.headers.get("traceparent")).toBe("00-app-chosen");
    expect(seen[2]?.headers.has("traceparent")).toBe(false);
    expect(seen[3]?.headers.has("traceparent")).toBe(false);
    expect(results).toEqual([-200, 200, -200, 200, 404]);
  });

  it("traces fetch end to end when instrumentation is enabled", async () => {
    const server = fakeServer();
    const g = globalThis as { fetch: typeof fetch };
    const original = g.fetch;
    let sent: Headers | undefined;
    const network = (async (_input: string, init?: RequestInit) => {
      sent = new Headers(init?.headers);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    g.fetch = network;
    try {
      const c = make(
        options({
          fetch: server.fetch,
          performance: { instrumentFetch: true, webVitals: false, tracePropagationTargets: ["https://api.example.invalid"] },
        }),
      );
      // The instrumentation loads in the background and then wraps fetch.
      await vi.waitFor(() => expect(g.fetch).not.toBe(network));
      await fetch("https://api.example.invalid/users/42?q=secret");
      await c.flush();
      const request = spans(server).find((e: any) => e.name === "http.request");
      expect(request).toMatchObject({ attrs: { method: "GET", path: "/users/:id", status: 200 }, status: "ok" });
      expect(sent?.get("traceparent")).toBe(`00-${request.traceId}-${request.spanId}-01`);
      expect(JSON.stringify(request)).not.toContain("secret");
    } finally {
      g.fetch = original;
    }
  });
});
