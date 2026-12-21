import { afterEach, describe, expect, it } from "bun:test";
import { createPulso, memoryStorage, type StorageAdapter } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const LIFECYCLE = ["app_installed", "app_updated", "app_opened", "app_backgrounded"];

const clients: { close(): void }[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

/** React Native AppState stand-in. */
const fakeAppState = (currentState = "active") => {
  const listeners = new Set<(state: string) => void>();
  return {
    currentState,
    listeners,
    addEventListener: (_type: "change", listener: (state: string) => void) => {
      listeners.add(listener);
      return { remove: () => void listeners.delete(listener) };
    },
    set: (state: string) => {
      for (const listener of listeners) listener(state);
    },
  };
};

const server = () => fakeServer((path) => (path === "/v1/flags" ? { json: { flags: {} } } : { json: { accepted: 1 } }));
/** Storage writes are queued; let them land before the next launch reads them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const launch = async (storage: StorageAdapter, extra: Record<string, unknown> = {}) => {
  const s = server();
  const appState = fakeAppState();
  const c = createPulso(options({ fetch: s.fetch, storage, appState, autocapture: true, ...extra }));
  clients.push(c);
  await c.ready;
  return { c, s, appState };
};
const lifecycle = (events: any[]) =>
  events.filter((e) => e.kind === "track" && LIFECYCLE.includes(e.name)).map((e) => [e.name, e.props]);

describe("lifecycle autocapture", () => {
  it("sends install, opens and backgrounds with only their own props", async () => {
    const { c, s, appState } = await launch(memoryStorage());
    c.setSuperProperties({ plan: "pro" });
    appState.set("background");
    appState.set("active");
    appState.set("inactive");
    appState.set("active");
    await c.flush();
    expect(lifecycle(s.events())).toEqual([
      ["app_installed", { version: "1.2.0" }],
      ["app_opened", { fromBackground: false }],
      ["app_backgrounded", undefined],
      ["app_opened", { fromBackground: true }],
    ]);
    // The SDK still runs its own background handling.
    expect(s.events().some((e: any) => e.kind === "session_end")).toBe(true);
  });

  it("detects updates against the stored version and build", async () => {
    const storage = memoryStorage();
    const first = await launch(storage, { app: { version: "1.2.0", buildNumber: "7", platform: "ios" } });
    await first.c.flush();
    first.c.close();
    await settle();

    const same = await launch(storage, { app: { version: "1.2.0", buildNumber: "7", platform: "ios" } });
    await same.c.flush();
    expect(lifecycle(same.s.events())).toEqual([["app_opened", { fromBackground: false }]]);
    same.c.close();
    await settle();

    const updated = await launch(storage, { app: { version: "1.3.0", buildNumber: "9", platform: "ios" } });
    await updated.c.flush();
    expect(lifecycle(updated.s.events())).toEqual([
      ["app_updated", { version: "1.3.0", build: "9", previousVersion: "1.2.0", previousBuild: "7" }],
      ["app_opened", { fromBackground: false }],
    ]);
  });

  it("sends no install when earlier Pulso state exists, but stores the version", async () => {
    const storage = memoryStorage();
    const before = createPulso(options({ fetch: server().fetch, storage }));
    await before.flush();
    before.close();
    await settle();

    const enabled = await launch(storage);
    await enabled.c.flush();
    expect(lifecycle(enabled.s.events())).toEqual([["app_opened", { fromBackground: false }]]);
    enabled.c.close();
    await settle();

    const updated = await launch(storage, { app: { version: "2.0.0", platform: "ios" } });
    await updated.c.flush();
    expect(lifecycle(updated.s.events())[0]).toEqual(["app_updated", { version: "2.0.0", previousVersion: "1.2.0" }]);
  });

  it("skips install detection when the app version is unknown", async () => {
    const storage = memoryStorage();
    const { c, s } = await launch(storage, { app: { platform: "ios" } });
    await c.flush();
    expect(lifecycle(s.events())).toEqual([["app_opened", { fromBackground: false }]]);
    expect(await storage.getItem("pulso:pk_test_123:version")).toBeNull();
  });

  it("waits for the first foreground when launched in the background", async () => {
    const s = server();
    const appState = fakeAppState("background");
    const c = createPulso(options({ fetch: s.fetch, appState, autocapture: { lifecycle: true } }));
    clients.push(c);
    await c.ready;
    appState.set("active");
    await c.flush();
    expect(lifecycle(s.events())).toEqual([
      ["app_installed", { version: "1.2.0" }],
      ["app_opened", { fromBackground: false }],
    ]);
  });

  it("follows consent, sampling and beforeSend", async () => {
    const denied = await launch(memoryStorage(), { consent: { analytics: false } });
    denied.appState.set("background");
    denied.appState.set("active");
    await denied.c.flush();
    expect(lifecycle(denied.s.events())).toEqual([]);

    const filtered = await launch(memoryStorage(), {
      eventSampleRates: { app_installed: 0 },
      beforeSend: (e: any) => (e.name === "app_backgrounded" ? null : e),
    });
    filtered.appState.set("background");
    await filtered.c.flush();
    expect(lifecycle(filtered.s.events())).toEqual([["app_opened", { fromBackground: false }]]);
  });

  it("stays off by default and without AppState", async () => {
    const storage = memoryStorage();
    const s = server();
    const appState = fakeAppState();
    const off = createPulso(options({ fetch: s.fetch, storage, appState }));
    clients.push(off);
    await off.ready;
    appState.set("background");
    appState.set("active");
    await off.flush();
    expect(lifecycle(s.events())).toEqual([]);
    expect(await storage.getItem("pulso:pk_test_123:version")).toBeNull();

    const noAppState = createPulso(options({ fetch: s.fetch, autocapture: true }));
    clients.push(noAppState);
    await noAppState.ready;
    await noAppState.flush();
    expect(lifecycle(s.events())).toEqual([]);
  });

  it("removes its AppState listener on close", async () => {
    const { c, appState } = await launch(memoryStorage());
    expect(appState.listeners.size).toBe(1);
    c.close();
    expect(appState.listeners.size).toBe(0);
  });
});
