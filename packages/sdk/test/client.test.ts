import { afterEach, describe, expect, it, vi } from "bun:test";
import { createPulso, memoryStorage, normalizeUrl } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const clients: { close(): void }[] = [];
const make = (...args: Parameters<typeof createPulso>) => {
  const c = createPulso(...args);
  clients.push(c);
  return c;
};
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  vi.restoreAllMocks();
});

describe("Configuration", () => {
  it("disables the client for a missing endpoint, missing key or secret key", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = fakeServer();
    for (const extra of [{ endpoint: "" }, { publicKey: null }, { publicKey: "sk_live_x" }, { enabled: false }]) {
      const c = make(options({ fetch: server.fetch, defaults: { a: true }, ...extra }));
      expect(c.enabled).toBe(false);
      expect(c.getFlag("a")).toBe(true);
      c.track("x");
      await c.flush();
      await expect(c.reportBug({ message: "x" })).rejects.toThrow(/disabled/);
    }
    expect(server.calls).toHaveLength(0);
    expect(err).toHaveBeenCalledOnce();
  });

  it("refuses API tokens and webhook secrets in place of the public key, without sending them", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = fakeServer();
    for (const publicKey of ["pat_0123456789abcdef", " rcw_0123456789abcdef", "Bearer rcw_0123456789abcdef"]) {
      const c = make(options({ fetch: server.fetch, publicKey }));
      expect(c.enabled).toBe(false);
      c.track("x");
      await c.flush();
    }
    expect(server.calls).toHaveLength(0);
    expect(err).toHaveBeenCalledTimes(3);
    expect(String(err.mock.calls[0]?.[0])).toContain("Use the app's public key (pk_…)");
    expect(JSON.stringify(err.mock.calls)).not.toContain("0123456789abcdef");
  });
});

describe("Events", () => {
  it("sends batched contextual events without CORS preflight", async () => {
    const server = fakeServer((path) => (path === "/v1/flags" ? { json: { flags: {} } } : { json: { accepted: 1 } }));
    const c = make(options({ fetch: server.fetch, device: { model: "iPhone15" } }));
    void c.identify("user-1");
    c.track("purchase_started", { plan: "pro" });
    c.screen("Paywall");
    await c.flush();

    const ingest = server.calls.find((x) => x.path === "/v1/ingest")!;
    expect(ingest.key).toBe("pk_test_123");
    expect(ingest.contentType).toMatch(/^text\/plain/);
    expect(ingest.body.device).toEqual({ model: "iPhone15" });
    const kinds = server.events().map((e: any) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["session_start", "identify", "track", "screen"]));
    const track = server.events().find((e: any) => e.kind === "track");
    expect(track).toMatchObject({
      name: "purchase_started",
      props: { plan: "pro" },
      userId: "user-1",
      sessionId: c.getSessionId(),
      anonymousId: c.getAnonymousId(),
      ctx: { appVersion: "1.2.0", platform: "ios" },
    });
    // The userId never goes in the URL.
    expect(server.calls.every((x) => !x.url.includes("user-1"))).toBe(true);
  });

  it("persists offline events and sends them on restart", async () => {
    const storage = memoryStorage();
    let online = false;
    const server = fakeServer(() => (online ? { json: { ok: true } } : "network-error"));
    const a = make(options({ fetch: server.fetch, storage }));
    a.track("offline_event");
    await a.flush();
    a.close();
    expect(server.events().filter((e: any) => e.name === "offline_event")).toHaveLength(1); // intento fallido

    online = true;
    server.calls.length = 0;
    const b = make(options({ fetch: server.fetch, storage }));
    await b.flush();
    expect(server.events().map((e: any) => e.name)).toContain("offline_event");
  });

  it("treats captive portal HTML as a failed delivery", async () => {
    let portal = true;
    const server = fakeServer((path) =>
      path === "/v1/ingest" && portal ? { text: "<html>login wifi</html>" } : { json: { ok: true } },
    );
    const c = make(options({ fetch: server.fetch }));
    c.track("x");
    await c.flush();
    portal = false;
    server.calls.length = 0;
    await c.flush();
    expect(server.events().map((e: any) => e.name)).toContain("x");
  });

  it("retries a rejected batch individually and drops only invalid events", async () => {
    const server = fakeServer((path, body) => {
      if (path !== "/v1/ingest") return { json: { flags: {} } };
      const bad = body.events.some((e: any) => e.name === "bad");
      return bad ? { status: 400, json: { error: "invalid" } } : { json: { ok: true } };
    });
    const c = make(options({ fetch: server.fetch }));
    c.track("good1");
    c.track("bad");
    c.track("good2");
    await c.flush();
    const delivered = server.calls
      .filter((x) => x.path === "/v1/ingest" && x.body.events.length === 1 && x.body.events[0].name !== "bad")
      .map((x) => x.body.events[0].name);
    expect(delivered).toEqual(expect.arrayContaining(["good1", "good2"]));
  });

  it("setAnalytics(false) drops analytics and keeps errors", async () => {
    const server = fakeServer(() => "network-error");
    const c = make(options({ fetch: server.fetch }));
    await c.ready;
    c.track("a");
    c.captureException(new Error("boom"));
    c.setAnalytics(false);
    c.track("b");
    server.calls.length = 0;
    await c.flush();
    const kinds = server.events().map((e: any) => e.kind);
    expect(kinds).toEqual(["error"]);
  });

  it("beforeSend can modify or drop events", async () => {
    const server = fakeServer();
    const c = make(
      options({
        fetch: server.fetch,
        beforeSend: (e: any) =>
          e.kind === "track" && e.name === "secret" ? null : { ...e, props: { ...e.props, scrubbed: true } },
      }),
    );
    c.track("secret");
    c.track("public");
    await c.flush();
    const names = server
      .events()
      .filter((e: any) => e.kind === "track")
      .map((e: any) => [e.name, e.props?.scrubbed]);
    expect(names).toEqual([["public", true]]);
  });
});

describe("Errors", () => {
  it("deduplicates errors, ignores matching patterns and limits the rate", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch, ignoreErrors: [/ResizeObserver/], maxErrorsPerMinute: 3 }));
    for (let i = 0; i < 10; i++) c.captureException(new Error("same"));
    c.captureException(new Error("ResizeObserver loop limit exceeded"));
    c.captureException(new Error("Script error."));
    for (let i = 0; i < 10; i++) c.captureException(new Error(`distinct ${i}`));
    await c.flush();
    const errors = server.events().filter((e: any) => e.kind === "error");
    expect(errors.map((e: any) => e.message)).toEqual(["same", "distinct 0", "distinct 1"]);
  });

  it("attaches breadcrumbs and tolerates unusual values", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch }));
    const evil = {
      get message(): string {
        throw new Error("getter");
      },
    };
    const circular: any = { a: 1 };
    circular.self = circular;
    c.screen("Home");
    c.track("tap_buy");
    expect(() => c.captureException(evil)).not.toThrow();
    c.captureException(new Error("with extra"), { extra: { circular, big: 10n } });
    await c.flush();
    const errors = server.events().filter((e: any) => e.kind === "error");
    const withExtra = errors.find((e: any) => e.message === "with extra");
    expect(withExtra.extra).toEqual({ circular: { a: 1, self: "[Circular]" }, big: "10" });
    expect(withExtra.breadcrumbs.map((b: any) => b.message)).toEqual(expect.arrayContaining(["Home", "tap_buy"]));
  });

  it("persists fatal errors immediately", async () => {
    const storage = memoryStorage();
    const server = fakeServer(() => "network-error");
    const c = make(options({ fetch: server.fetch, storage }));
    c.captureException(new Error("crash"), { fatal: true }); // before `ready`
    const saved = [await storage.getItem("pulso:pk_test_123:queue"), await storage.getItem("pulso:pk_test_123:emergency")].join(
      "",
    );
    expect(saved).toContain("crash");
  });

  it("keeps the build of native reports and sends hangs as non-fatal, outside the session", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch, app: { version: "1.4.0", buildNumber: "42" } }));
    c.captureNativeCrash({
      type: "ANR",
      ts: 1_700_000_000_000,
      stack: '"main" prio=5 tid=1 Blocked\n  at a.b(SourceFile:5)',
      message: "Application Not Responding: Input dispatching timed out",
      version: "1.3.0",
      build: "41",
    });
    c.captureNativeCrash({ type: "AppHang", ts: 1_700_000_000_001, message: "App hang for 2500 ms", fatal: false });
    c.captureNativeCrash({ type: "AndroidCrash", ts: 1_700_000_000_002 });
    await c.flush();
    const [anr, hang, crash] = server.events().filter((e: any) => e.kind === "error");
    expect(anr).toMatchObject({ fatal: true, message: "Application Not Responding: Input dispatching timed out" });
    expect(anr.ctx).toEqual({ platform: expect.any(String), appVersion: "1.3.0", buildNumber: "41" });
    expect(hang).toMatchObject({ type: "AppHang", fatal: false, handled: false, message: "App hang for 2500 ms" });
    expect(hang.sessionId).toBeUndefined();
    expect(crash).toMatchObject({ fatal: true, message: "Native crash" });
  });
});

describe("Flags", () => {
  it("uses defaults before fetching flags and falls back on type mismatches", async () => {
    const server = fakeServer((path) =>
      path === "/v1/flags" ? { json: { flags: { paywall: "b", limit: "oops" }, etag: "v1" } } : { json: {} },
    );
    const c = make(options({ fetch: server.fetch, defaults: { paywall: "a", limit: 10 } }));
    expect(c.getFlag("paywall")).toBe("a");
    let changes = 0;
    c.subscribe(() => changes++);
    await c.refreshFlags();
    expect(c.getFlag("paywall")).toBe("b");
    expect(c.getFlag("limit")).toBe(10);
    expect(changes).toBe(1);
    const req = server.calls.find((x) => x.path === "/v1/flags")!;
    expect(req.body.context).toMatchObject({ platform: "ios", appVersion: "1.2.0" });
  });

  it("identify refreshes flags for the new user", async () => {
    const server = fakeServer((path, body) =>
      path === "/v1/flags" ? { json: { flags: { beta: body.context.userId === "vip" } } } : { json: {} },
    );
    const c = make(options({ fetch: server.fetch, defaults: { beta: false } }));
    await c.refreshFlags();
    expect(c.isEnabled("beta")).toBe(false);
    await c.identify("vip");
    expect(c.isEnabled("beta")).toBe(true);
  });
});

describe("Sessions", () => {
  it("resumes valid sessions and replaces expired ones", async () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const a = make(options({ fetch: server.fetch, storage }));
    await a.ready;
    const first = a.getSessionId();
    a.close();

    const b = make(options({ fetch: server.fetch, storage }));
    await b.ready;
    expect(b.getSessionId()).toBe(first);
    b.close();

    const raw = JSON.parse((await storage.getItem("pulso:pk_test_123:session"))!);
    await storage.setItem("pulso:pk_test_123:session", JSON.stringify({ ...raw, lastActivity: Date.now() - 31 * 60_000 }));
    const c = make(options({ fetch: server.fetch, storage }));
    await c.ready;
    expect(c.getSessionId()).not.toBe(first);
  });
});

describe("Performance", () => {
  it("measures spans and normalizes HTTP paths", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch }));
    const span = c.startSpan("checkout.load", { step: "cart" });
    expect(span.end()).toBeGreaterThanOrEqual(0);
    await c.measure("db.query", async () => 42);
    c.markAppReady({ startedAt: Date.now() - 1200 });
    await c.flush();
    const perf = server.events().filter((e: any) => e.kind === "perf");
    expect(perf.map((e: any) => e.name)).toEqual(["checkout.load", "db.query", "app.start"]);
    expect(perf[2].value).toBeGreaterThanOrEqual(1200);
    expect(normalizeUrl("https://api.x.com/users/123/orders/9f1c2b3a-1111-4222-8333-444455556666?x=1")).toEqual({
      host: "api.x.com",
      path: "/users/:id/orders/:id",
    });
  });
});

describe("RevenueCat", () => {
  it("linkRevenueCat sends an alias with the appUserID", async () => {
    const server = fakeServer();
    const c = make(options({ fetch: server.fetch }));
    c.linkRevenueCat("$RCAnonymousID:abc");
    await c.ready;
    await c.flush();
    expect(server.events().find((e: any) => e.kind === "alias")).toMatchObject({
      provider: "revenuecat",
      externalId: "$RCAnonymousID:abc",
    });
  });
});

describe("Feedback", () => {
  it("queues offline submissions and retries after reconnection", async () => {
    let online = false;
    const server = fakeServer((path) =>
      path === "/v1/feedback" ? (online ? { json: { id: "fb_1" } } : "network-error") : { json: {} },
    );
    const c = make(options({ fetch: server.fetch }));
    const res = await c.reportBug({ message: "no carga" });
    expect(res).toEqual({ queued: true });
    expect(c.pendingFeedback()).toBe(1);
    online = true;
    await c.flush();
    expect(c.pendingFeedback()).toBe(0);
    const sent = server.calls.filter((x) => x.path === "/v1/feedback").at(-1)!.body;
    expect(sent).toMatchObject({ kind: "bug", message: "no carga", platform: "ios" });
  });

  it("rejects with the server message on a 4xx response", async () => {
    const server = fakeServer((path) =>
      path === "/v1/feedback" ? { status: 422, json: { message: "mensaje vacío" } } : { json: {} },
    );
    const c = make(options({ fetch: server.fetch }));
    await expect(c.requestFeature({ message: "" })).rejects.toThrow("mensaje vacío");
  });
});
