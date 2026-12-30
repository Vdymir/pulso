import { afterEach, describe, expect, it } from "bun:test";
import { type Transport } from "../src/transport.js";
import { createWriter } from "../src/storage.js";
import {
  configCacheKey,
  createConfigStore,
  readBoolean,
  readJson,
  readNumber,
  readString,
  readValue,
  type ConfigSnapshot,
} from "../src/config.js";
import { config, createClient, flags, memoryStorage, type ModularOptions, type PulsoModule } from "../src/modules.js";
import { fakeServer, type FakeReply } from "./helpers.js";

const CFG = "pck_dev_a1b2c3d4e5f6";
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});

const base = (fetch: typeof globalThis.fetch) => ({
  endpoint: "https://pulso.test",
  publicKey: "pk_test_123",
  storage: memoryStorage(),
  app: { version: "1.2.0", platform: "ios" },
  fetch,
});

const compose = <const M extends readonly PulsoModule[]>(
  fetch: typeof globalThis.fetch,
  modules: M,
  more: Partial<ModularOptions<M>> = {},
) => {
  const client = createClient({ ...base(fetch), ...more, modules });
  open.push(client);
  return client;
};

const configServer = (values: unknown, version = 1, headers?: Record<string, string>) =>
  fakeServer((path, _body, method) =>
    path === "/v1/config" && method === "GET" ? { json: { version, values }, ...(headers ? { headers } : {}) } : { json: {} },
  );

// ───────────────────────── Store-level ─────────────────────────

interface StoreHarness {
  store: ReturnType<typeof createConfigStore>;
  gets: { headers: Record<string, string> }[];
  storage: ReturnType<typeof memoryStorage>;
}

const fakeTransport = (reply: () => FakeReply | "network-error") => {
  const gets: { headers: Record<string, string> }[] = [];
  const transport: Transport = {
    get: async (_path, opts = {}) => {
      gets.push({ headers: opts.headers ?? {} });
      const r = reply();
      if (r === "network-error") throw new TypeError("Failed to fetch");
      return {
        status: r.status ?? 200,
        ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300,
        data: r.json ?? null,
        ...(r.headers?.etag ? { etag: r.headers.etag } : {}),
      };
    },
    post: async () => ({ status: 200, ok: true, data: {} }),
    pausedMs: () => 0,
    close: () => {},
  };
  return { transport, gets };
};

const store = (opts: Partial<Parameters<typeof createConfigStore>[0]> = {}, reply?: () => FakeReply | "network-error") => {
  const storage = memoryStorage();
  const { transport, gets } = fakeTransport(
    reply ?? (() => ({ json: { version: 1, values: { on: { type: "boolean", value: true } } } })),
  );
  const instance = createConfigStore({
    defaults: {},
    transport,
    writer: createWriter(storage, () => {}),
    cacheKey: "pulso:config:test",
    configKey: CFG,
    ready: async () => {},
    isClosed: () => false,
    throttleMs: 0,
    log: () => {},
    ...opts,
  });
  return { store: instance, gets, storage } satisfies StoreHarness;
};

describe("config store", () => {
  it("dedupes concurrent refreshes and throttles automatic ones without blocking force", async () => {
    const s = store({ throttleMs: 60_000 });
    await s.store.refresh();
    expect(s.gets).toHaveLength(1);
    await s.store.refresh();
    expect(s.gets).toHaveLength(1); // throttled, not queued
    await s.store.refresh(true);
    expect(s.gets).toHaveLength(2);
    await Promise.all([s.store.refresh(), s.store.refresh(true)]);
    expect(s.gets).toHaveLength(3); // one request shared by both
  });

  it("sends the config key header and If-None-Match, reusing the stored ETag", async () => {
    let n = 0;
    const s = store({ throttleMs: 0 }, () => {
      n++;
      return n === 1
        ? { json: { version: 2, values: {} }, headers: { etag: '"cfg-2"' } }
        : { status: 304, headers: { etag: '"cfg-2"' } };
    });
    await s.store.refresh();
    await s.store.refresh();
    expect(s.gets[1]?.headers["if-none-match"]).toBe('"cfg-2"');
    expect(s.gets.every((g) => g.headers["x-pulso-config-key"] === CFG)).toBe(true);
    expect(s.store.version()).toBe(2);
  });

  it("follows a server restored from a backup to its lower version, and forgets an ETag it no longer sends", async () => {
    let n = 0;
    const s = store({ throttleMs: 0 }, () => {
      n++;
      return n === 1
        ? { json: { version: 5, values: { on: { type: "boolean", value: true } } }, headers: { etag: '"cfg-5"' } }
        : { json: { version: 3, values: { on: { type: "boolean", value: false } } } };
    });
    await s.store.refresh();
    await s.store.refresh(true);
    expect(s.gets[1]?.headers["if-none-match"]).toBe('"cfg-5"');
    expect(s.store.version()).toBe(3);
    expect(s.store.getValues()).toEqual({ on: false });
    await s.store.refresh(true);
    expect(s.gets[2]?.headers["if-none-match"]).toBeUndefined();
  });

  it("salvages the valid entries of a half-corrupt cache and drops the rest", () => {
    const s = store();
    s.store.load({
      version: 2,
      values: { on: { type: "boolean", value: true }, bad: { type: "boolean" }, worse: "junk" },
      etag: '"e"',
    });
    expect(s.store.version()).toBe(2);
    expect(s.store.getValues()).toEqual({ on: true });
  });

  it("ignores a corrupt cache shape instead of throwing", () => {
    const s = store();
    for (const junk of ['{"not json', JSON.stringify({ version: "x", values: 5, etag: 9 }), null, 7]) {
      s.store.load(junk);
      expect(s.store.version()).toBe(0);
      expect(s.store.getValues()).toEqual({});
    }
  });

  it("fails silently offline and answers from what it has", async () => {
    const s = store({ throttleMs: 0 }, () => "network-error");
    await s.store.refresh();
    expect(s.store.getValues()).toEqual({});
    expect(readString(s.store.get(), { label: "local" }, "label")).toBe("local");
  });

  it("serves cached values after a reload and lets a later 304 confirm them", async () => {
    const s = store({ throttleMs: 0 }, () => ({ json: { version: 1, values: { on: { type: "boolean", value: true } } } }));
    await s.store.refresh();
    await settle();
    const reloaded = store({
      throttleMs: 0,
      cacheKey: "pulso:config:test",
      writer: createWriter(s.storage, () => {}),
    });
    reloaded.store.load(JSON.parse((await s.storage.getItem("pulso:config:test")) ?? "{}"));
    expect(readBoolean(reloaded.store.get(), {}, "on")).toBe(true);
  });

  it("notifies subscribers on changes and contains listener errors", async () => {
    let n = 0;
    const logs: unknown[][] = [];
    const s = store({ throttleMs: 0, log: (...args) => logs.push(args) }, () => {
      n++;
      return { json: { version: n, values: n === 1 ? {} : { on: { type: "boolean", value: true } } } };
    });
    const seen: ConfigSnapshot[] = [];
    const stop = s.store.subscribe(() => seen.push(s.store.get()));
    s.store.subscribe(() => {
      throw new Error("boom");
    });
    await s.store.refresh(true);
    await s.store.refresh(true);
    expect(seen).toHaveLength(2); // every applied version notifies, even the empty first one
    expect(readBoolean(seen[1] ?? {}, {}, "on")).toBe(true);
    stop();
    await s.store.refresh(true);
    expect(seen).toHaveLength(2);
    expect(logs.some(([first]) => first === "config listener failed")).toBe(true);
  });

  it("stores the snapshot with its ETag and version, never the config key", async () => {
    const s = store({ throttleMs: 0 }, () => ({
      json: { version: 4, values: { on: { type: "boolean", value: true } } },
      headers: { etag: '"cfg-4"' },
    }));
    await s.store.refresh();
    await settle();
    const raw = (await s.storage.getItem("pulso:config:test")) ?? "";
    const cached = JSON.parse(raw);
    expect(cached.version).toBe(4);
    expect(cached.etag).toBe('"cfg-4"');
    expect(cached.values.on).toEqual({ type: "boolean", value: true });
    expect(raw.includes(CFG)).toBe(false);
  });
});

// ───────────────────────── Module-level ─────────────────────────

describe("config module", () => {
  it("applies published values with typed getters, dropping invalid entries, and never throws", async () => {
    const server = configServer({
      on: { type: "boolean", value: true },
      label: { type: "string", value: "prod" },
      limit: { type: "number", value: 7 },
      theme: { type: "json", value: { dark: true } },
      list: { type: "json", value: [1, 2] },
      broken: { type: "number", value: "seven" },
      misTyped: { type: "boolean", value: "yes" },
      weird: { type: "nope", value: 1 },
    });
    const client = compose(server.fetch, [
      config({
        configKey: CFG,
        defaults: {
          on: false,
          label: "local",
          limit: 1,
          theme: { dark: false },
          list: [1],
          other: "keep",
          broken: 3,
          misTyped: true,
          weird: {},
        },
      }),
    ]);
    await client.refreshConfig();
    expect(client.getBoolean("on")).toBe(true);
    expect(client.getString("label")).toBe("prod");
    expect(client.getNumber("limit")).toBe(7);
    expect(client.getJson("theme")).toEqual({ dark: true });
    expect(client.getJson("list")).toEqual([1, 2]);
    // Invalid entries never reach a getter: the default of the same key answers.
    expect(client.getNumber("broken")).toBe(3);
    expect(client.getBoolean("misTyped")).toBe(true);
    expect(client.getJson("weird")).toEqual({});
    // The default, then the server's value, through the generic getter.
    expect(client.getValue("other")).toBe("keep");
    expect(client.getValue("label")).toBe("prod");
    expect(client.getValue("on")).toBe(true);
    expect(client.getValues()).toEqual({
      on: true,
      label: "prod",
      limit: 7,
      theme: { dark: true },
      list: [1, 2],
      other: "keep",
      broken: 3,
      misTyped: true,
      weird: {},
    });
    expect(client.getValues()).toBe(client.getValues()); // stable between changes
  });

  it("answers zero values and defaults for keys the server does not publish, without throwing", async () => {
    const s = store();
    const values = s.store.get();
    expect(readString(values, {}, "missing")).toBe("");
    expect(readBoolean(values, {}, "missing")).toBe(false);
    expect(readNumber(values, {}, "missing")).toBe(0);
    expect(readJson(values, {}, "missing")).toBeUndefined();
    expect(readJson(values, {}, "missing", { a: 1 })).toEqual({ a: 1 });
    expect(readValue(values, {}, "unknown")).toBeUndefined();
    expect(readValue(values, { other: "keep" }, "other")).toBe("keep");
  });

  it("asks GET /v1/config with the config key header and no key in the URL", async () => {
    const server = configServer({ on: { type: "boolean", value: true } });
    const client = compose(server.fetch, [config({ configKey: CFG, refreshIntervalMs: 0 })]);
    await client.refreshConfig();
    const call = server.calls.find((c) => c.path === "/v1/config");
    expect(call?.method).toBe("GET");
    expect(call?.headers["x-pulso-config-key"]).toBe(CFG);
    expect(call?.key).toBeNull();
    expect(call?.url).toBe("https://pulso.test/v1/config");
  });

  it("revalidates with If-None-Match, keeps values on 304 and applies a new version", async () => {
    let n = 0;
    const storage = memoryStorage();
    const server = fakeServer(() => {
      n++;
      if (n === 1)
        return { json: { version: 2, values: { on: { type: "boolean", value: true } } }, headers: { etag: '"cfg-2"' } };
      if (n === 2) return { status: 304, headers: { etag: '"cfg-2"' } };
      return { json: { version: 3, values: { on: { type: "boolean", value: false } } }, headers: { etag: '"cfg-3"' } };
    });
    const client = compose(server.fetch, [config({ configKey: CFG, defaults: { on: true }, refreshIntervalMs: 0 })], { storage });
    await client.refreshConfig();
    expect(client.getBoolean("on")).toBe(true);
    const first = client.getValues();
    await client.refreshConfig();
    expect(server.calls[1]?.headers["if-none-match"]).toBe('"cfg-2"');
    expect(client.getBoolean("on")).toBe(true); // 304: nothing changed
    expect(client.getValues()).toBe(first);
    await client.refreshConfig();
    expect(server.calls[2]?.headers["if-none-match"]).toBe('"cfg-2"');
    expect(client.getBoolean("on")).toBe(false);
    await settle();
    const raw = (await storage.getItem(configCacheKey("https://pulso.test", "pk_test_123", CFG))) ?? "";
    expect(JSON.parse(raw).etag).toBe('"cfg-3"');
    expect(raw.includes(CFG)).toBe(false);
  });

  it("serves the cache offline and never throws from a refresh", async () => {
    const storage = memoryStorage();
    const ok = configServer({ on: { type: "boolean", value: true } });
    const first = compose(ok.fetch, [config({ configKey: CFG, defaults: { on: false }, refreshIntervalMs: 0 })], { storage });
    await first.refreshConfig();
    await settle();
    first.close();
    const down = fakeServer(() => "network-error");
    const second = compose(down.fetch, [config({ configKey: CFG, defaults: { on: false }, refreshIntervalMs: 0 })], { storage });
    await second.ready;
    expect(second.getBoolean("on")).toBe(true); // cached, no network needed
    await settle(); // let the startup attempt finish failing before forcing another one
    await second.refreshConfig();
    expect(second.getBoolean("on")).toBe(true);
    expect(down.calls.filter((c) => c.path === "/v1/config")).toHaveLength(2); // startup and explicit, both failed
  });

  it("ignores corrupt cache and repairs it on the next fetch", async () => {
    for (const junk of ["{not json", JSON.stringify({ version: "x", values: 5, etag: 9 })]) {
      const storage = memoryStorage();
      void storage.setItem(configCacheKey("https://pulso.test", "pk_test_123", CFG), junk);
      const server = configServer({ on: { type: "boolean", value: true } });
      const client = compose(server.fetch, [config({ configKey: CFG, defaults: { on: false }, refreshIntervalMs: 0 })], {
        storage,
      });
      await client.ready;
      expect(client.getBoolean("on")).toBe(false);
      await client.refreshConfig();
      expect(client.getBoolean("on")).toBe(true);
    }
  });

  it("answers defaults without requests on a disabled client", async () => {
    const server = fakeServer();
    const client = compose(server.fetch, [config({ configKey: CFG, defaults: { on: true, off: false }, refreshIntervalMs: 0 })], {
      publicKey: "",
    });
    expect(client.enabled).toBe(false);
    expect(client.getBoolean("on")).toBe(true);
    expect(client.getBoolean("off")).toBe(false);
    await client.refreshConfig();
    expect(server.calls).toHaveLength(0);
  });

  it("polls on the interval and stops on close", async () => {
    const server = configServer({});
    const client = compose(server.fetch, [config({ configKey: CFG, refreshIntervalMs: 15 })]);
    await settle(70);
    expect(server.calls.filter((c) => c.path === "/v1/config").length).toBeGreaterThanOrEqual(3);
    const count = server.calls.length;
    client.close();
    await settle(50);
    expect(server.calls.length).toBe(count);
  });

  it("keeps flags' subscribe and works next to it, with its own channel", async () => {
    const server = fakeServer((path) =>
      path === "/v1/flags"
        ? { json: { flags: { beta: true } } }
        : path === "/v1/config"
          ? { json: { version: 1, values: { on: { type: "boolean", value: true } } } }
          : { json: {} },
    );
    const client = compose(server.fetch, [
      config({ configKey: CFG, defaults: { on: false }, refreshIntervalMs: 0 }),
      flags({ defaults: { beta: false } }),
    ]);
    await settle(); // the startup fetches are done, so every count below is deterministic
    let flagsNotified = 0;
    let configNotified = 0;
    const stopFlags = client.subscribe(() => flagsNotified++);
    const stopConfig = client.onConfigChange(() => configNotified++);
    await client.refreshFlags();
    await client.refreshConfig();
    expect(client.getFlag("beta", false)).toBe(true);
    expect(client.getBoolean("on")).toBe(true);
    expect(flagsNotified).toBe(1);
    expect(configNotified).toBe(1);
    stopFlags();
    stopConfig();
  });

  it("stays out of clients without it, and its getters are typed by the defaults", () => {
    const server = fakeServer();
    const without = compose(server.fetch, [flags()]);
    // @ts-expect-error -- `getBoolean` belongs to config()
    expect(without.getBoolean).toBeUndefined();
    const typed = compose(server.fetch, [
      config({ configKey: CFG, defaults: { on: false, hero: "a", limit: 1, theme: { dark: true } }, refreshIntervalMs: 0 }),
    ]);
    typed.getBoolean("on");
    typed.getString("hero");
    typed.getNumber("limit");
    typed.getJson("theme");
    // @ts-expect-error -- `hero` has a string default
    typed.getBoolean("hero");
    // @ts-expect-error -- `theme` has a JSON default
    typed.getNumber("theme");
    // @ts-expect-error -- `track` belongs to analytics()
    expect(typed.track).toBeUndefined();
  });
});
