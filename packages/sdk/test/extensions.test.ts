import { it, expect, vi } from "bun:test";
import { createPulso, createTypedPulso, memoryStorage, mmkvStorage, forEnvironment } from "../src/index.js";
import { commerce, revenueCat } from "../src/revenuecat.js";
import { options, fakeServer } from "./helpers.js";

it("checks event types and separates environments", () => {
  const c = createTypedPulso<{ buy: { source: "home" } }>({ enabled: false });
  c.track("buy", { source: "home" });
  // @ts-expect-error typed properties contract
  c.track("buy", { source: "settings" });
  // @ts-expect-error unknown event name
  c.track("unknown", {});
  expect(() => forEnvironment("prod", { prod: "pk_x", dev: "pk_x" }, {})).toThrow();
});

it("filters sensitive data and removes revoked categories", async () => {
  const server = fakeServer();
  const c = createPulso(
    options({ fetch: server.fetch, debug: true, eventSampleRates: { noise: 0 }, excludeScreens: ["/private"] }),
  );
  await c.ready;
  c.track("noise");
  c.screen("/private?secret=1");
  c.screen("/users/123?raw=true");
  c.screenDuration("/private", 500);
  c.track("ok", { nested: { password: "pass" }, message: "mail@example.com" });
  c.recordMetric("cpu", 1);
  c.captureMessage("secret");
  c.setConsent({ performance: false, crashes: false });
  await c.flush();
  const data = JSON.stringify(server.events());
  expect(data).not.toMatch(/noise|private|raw=true|mail@example|secret|"pass"|"perf"/);
  expect(data).toContain("/users/[id]");
  expect(c.inspect?.().pending).toBe(0);
  c.close();
});

it("restores blocks without duplicates and drops revoked events on startup", async () => {
  const storage = memoryStorage(),
    server = fakeServer();
  const cfg = options({
    storage,
    fetch: server.fetch,
    connectivity: (notify: (v: boolean) => void) => {
      notify(false);
      return () => {};
    },
  });
  const c = createPulso(cfg);
  await c.ready;
  for (let i = 0; i < 62; i++) c.track("queued", { i });
  c.captureMessage("revoked");
  await c.flush({ keepalive: true });
  await vi.waitFor(async () => expect(JSON.parse((await storage.getItem("pulso:pk_test_123:queue"))!).blocks.length).toBe(3));
  c.close();
  expect(server.calls).toHaveLength(0);
  const next = createPulso(options({ storage, fetch: server.fetch }));
  next.setConsent({ crashes: false });
  await next.flush();
  expect(server.events().filter((e) => e.name === "queued")).toHaveLength(62);
  expect(server.events().some((e) => e.kind === "error")).toBe(false);
  next.close();
});

it("isolates flags, sessions and properties between accounts", async () => {
  const storage = memoryStorage();
  const server = fakeServer(() => ({ json: { flags: { vip: true } } }));
  const first = createPulso(options({ storage, fetch: server.fetch, user: { id: "a" } }));
  await first.refreshFlags();
  const id = first.getAnonymousId(),
    session = first.getSessionId();
  first.close();
  const offline = fakeServer(() => "network-error");
  const next = createPulso(options({ storage, fetch: offline.fetch, user: { id: "b" }, defaults: { vip: false } }));
  await next.ready;
  expect(next.getAnonymousId()).not.toBe(id);
  expect(next.getSessionId()).not.toBe(session);
  expect(next.isEnabled("vip")).toBe(false);
  next.close();
});

it("syncs premium status and preserves cancellations without double counting revenue", async () => {
  const server = fakeServer(),
    remove = vi.fn();
  const purchases = {
    getAppUserID: async () => "rc-1",
    getCustomerInfo: async () => ({ entitlements: { active: { pro: {} } } }),
    addCustomerInfoUpdateListener: vi.fn(),
    removeCustomerInfoUpdateListener: remove,
  };
  const c = createPulso(options({ fetch: server.fetch, integrations: [revenueCat({ purchases })] }));
  await c.ready;
  await new Promise((r) => setTimeout(r, 0));
  const checkout = commerce(c),
    cancel = { userCancelled: true };
  await expect(checkout.purchase("p", () => Promise.reject(cancel))).rejects.toBe(cancel);
  await expect(checkout.restore(async () => 42)).resolves.toBe(42);
  await c.flush();
  expect(server.events().find((e) => e.name === "purchase_cancelled").props.premium).toBe(true);
  expect(server.events().filter((e) => e.kind === "alias")).toHaveLength(1);
  c.close();
  expect(remove).toHaveBeenCalledOnce();
});

it("persists crashes immediately with MMKV and gates inspection on debug mode", async () => {
  const store = new Map<string, string>();
  const storage = mmkvStorage({ getString: (k) => store.get(k), set: (k, v) => store.set(k, v), remove: (k) => store.delete(k) });
  const c = createPulso(options({ storage, fetch: fakeServer().fetch }));
  c.captureException(Error("fatal"), { fatal: true });
  expect(store.get("pulso:pk_test_123:emergency")).toContain("fatal");
  expect(c.inspect).toBeUndefined();
  await c.ready;
  c.close();
});

// Good test: #225 fixed startup when React Native provides window without browser listeners.
it("starts and sends events in React Native, where window has no addEventListener", async () => {
  vi.stubGlobal("window", {});
  try {
    const server = fakeServer();
    const c = createPulso(options({ fetch: server.fetch, captureUnhandled: true, autocapture: true }));
    await c.ready;
    c.track("opened");
    await c.flush();
    expect(server.events().map((e) => e.name)).toContain("opened");
    c.close();
  } finally {
    vi.unstubAllGlobals();
  }
});
