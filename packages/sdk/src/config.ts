// The remote config store: values the dashboard publishes per app and environment, read with typed getters
// that never throw. The module in `modules/config.ts` wires it into a client; flags are a separate feature.
import type { Transport } from "./transport.js";
import type { Writer } from "./storage.js";
import type { Register } from "./types.js";
import { isRecord, monotonic } from "./util.js";

// ───────────────────────── Types ─────────────────────────

/** The four kinds of values a config key can hold. */
export type ConfigValueType = "boolean" | "string" | "number" | "json";

/** A JSON config value: an object or an array. Booleans, strings and numbers have their own getters. */
export type ConfigJson = { [key: string]: ConfigValue } | ConfigValue[];

/** What a config value can be. */
export type ConfigValue = boolean | string | number | ConfigJson;

/** Local values of the app. Each default's type is what its getter expects from the server. */
export type ConfigDefaults = Record<string, ConfigValue>;

/**
 * Extend `Register.config` once to type `getValue` and `useConfig` throughout the app, like `Register.flags`.
 * The keys must match the `defaults` the app passes to `config()`.
 *
 * @example
 * declare module "@vdymirlabs/pulso" {
 *   interface Register {
 *     config: { "checkout-new": boolean; hero: string };
 *   }
 * }
 */
export type RegisteredConfig = Register extends { config: infer C extends ConfigDefaults } ? C : ConfigDefaults;

/** One member of a JSON default: primitives widen, nested JSON keeps its shape. */
type WidenMember<V> = V extends boolean ? boolean : V extends string ? string : V extends number ? number : V;

/** `false` → boolean, `"a"` → string, `3` → number, one level into objects and arrays. */
export type WidenConfig<T extends ConfigValue> = T extends boolean
  ? boolean
  : T extends string
    ? string
    : T extends number
      ? number
      : { [K in keyof T]: WidenMember<T[K]> };

/** One published value, kept with the type the dashboard declared for its key. */
export interface ConfigEntry {
  type: ConfigValueType;
  value: unknown;
}

/** The published values of the current snapshot, keyed by config key. Only enabled keys arrive here. */
export type ConfigSnapshot = Record<string, ConfigEntry>;

// ───────────────────────── Validation ─────────────────────────

const KINDS: readonly ConfigValueType[] = ["boolean", "string", "number", "json"];

/** A valid entry: a known type whose value is of that type, with finite numbers. */
export const isEntry = (entry: unknown): entry is ConfigEntry => {
  if (!isRecord(entry) || typeof entry.type !== "string" || !KINDS.includes(entry.type as ConfigValueType)) return false;
  return entry.type === "boolean"
    ? typeof entry.value === "boolean"
    : entry.type === "string"
      ? typeof entry.value === "string"
      : entry.type === "number"
        ? typeof entry.value === "number" && Number.isFinite(entry.value)
        : isRecord(entry.value) || Array.isArray(entry.value);
};

/** Keeps the valid entries of a published or stored `values` record, so corrupt ones never reach a getter. */
export const readValues = (input: unknown): ConfigSnapshot => {
  const values: ConfigSnapshot = {};
  if (!isRecord(input)) return values;
  for (const [key, entry] of Object.entries(input)) if (isEntry(entry)) values[key] = entry;
  return values;
};

// ───────────────────────── Getters ─────────────────────────

const own = (defaults: ConfigDefaults, key: string): ConfigValue | undefined =>
  Object.hasOwn(defaults, key) ? defaults[key] : undefined;

/** Whether a published entry holds the kind of value the app expects. */
const sameKind = (entry: ConfigEntry, value: ConfigValue): boolean =>
  entry.type === "json" ? isRecord(value) || Array.isArray(value) : entry.type === typeof value;

/** The value for `key`: the server's, else the default or `fallback`; `undefined` when neither has the key. */
export const readValue = (
  values: ConfigSnapshot,
  defaults: ConfigDefaults,
  key: string,
  fallback?: ConfigValue,
): ConfigValue | undefined => {
  const entry = values[key];
  const fb = fallback === undefined ? own(defaults, key) : fallback;
  if (!entry) return fb;
  if (fb === undefined) return entry.value as ConfigValue;
  return sameKind(entry, fb) ? (entry.value as ConfigValue) : fb;
};

/** The boolean for `key`: the server's, else `fallback`, else a boolean default, else `false`. Never throws. */
export const readBoolean = (values: ConfigSnapshot, defaults: ConfigDefaults, key: string, fallback?: boolean): boolean => {
  const entry = values[key];
  if (entry?.type === "boolean") return entry.value as boolean;
  if (fallback !== undefined) return fallback;
  const d = own(defaults, key);
  return typeof d === "boolean" ? d : false;
};

/** The string for `key`: the server's, else `fallback`, else a string default, else `""`. Never throws. */
export const readString = (values: ConfigSnapshot, defaults: ConfigDefaults, key: string, fallback?: string): string => {
  const entry = values[key];
  if (entry?.type === "string") return entry.value as string;
  if (fallback !== undefined) return fallback;
  const d = own(defaults, key);
  return typeof d === "string" ? d : "";
};

/** The number for `key`: the server's, else `fallback`, else a finite default, else `0`. Never throws. */
export const readNumber = (values: ConfigSnapshot, defaults: ConfigDefaults, key: string, fallback?: number): number => {
  const entry = values[key];
  if (entry?.type === "number") return entry.value as number;
  if (fallback !== undefined) return fallback;
  const d = own(defaults, key);
  return typeof d === "number" && Number.isFinite(d) ? d : 0;
};

/** The JSON value for `key`: the server's, else `fallback`, else a JSON default, else `undefined`. Never throws. */
export const readJson = <T extends ConfigJson>(
  values: ConfigSnapshot,
  defaults: ConfigDefaults,
  key: string,
  fallback?: T,
): T | undefined => {
  const entry = values[key];
  if (entry?.type === "json") return entry.value as T;
  if (fallback !== undefined) return fallback;
  const d = own(defaults, key);
  return isRecord(d) || Array.isArray(d) ? (d as T) : undefined;
};

// ───────────────────────── Store ─────────────────────────

/** What a refresh learned, so the next one can be a 304 and the app can start offline. */
interface ConfigCache {
  version: number;
  values: ConfigSnapshot;
  etag?: string;
}

export interface ConfigStore {
  /** The validated entries the server published, or `{}` before the first fetch. */
  get: () => ConfigSnapshot;
  /** The current snapshot version. `0` is the empty one. */
  version: () => number;
  /** Defaults overlaid with what the server published, cached between changes. */
  getValues: () => ConfigDefaults;
  load(cached: unknown): void;
  refresh(force?: boolean): Promise<void>;
  subscribe(listener: () => void): () => void;
  clearListeners: () => void;
}

export const createConfigStore = (opts: {
  defaults: ConfigDefaults;
  transport: Transport;
  writer: Writer;
  /** Storage key: a hash of endpoint, app key and config key, never the key itself. */
  cacheKey: string;
  configKey: string;
  ready: () => Promise<void>;
  isClosed: () => boolean;
  /** Minimum milliseconds between automatic refreshes (startup, foreground, connectivity). */
  throttleMs: number;
  log: (...args: unknown[]) => void;
}): ConfigStore => {
  let values: ConfigSnapshot = {};
  let merged: ConfigDefaults = { ...opts.defaults };
  let version = 0;
  let etag: string | undefined;
  let lastAttempt = -Infinity;
  const listeners = new Set<() => void>();
  let inflight: Promise<void> | null = null;

  const cache = (): ConfigCache => ({ version, values, ...(etag !== undefined ? { etag } : {}) });

  const notify = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (e) {
        opts.log("config listener failed", e);
      }
    }
  };

  /** Overlays the published values on the defaults, so `getValues` hands out one stable object per change. */
  const overlay = (next: ConfigSnapshot) => {
    values = next;
    merged = { ...opts.defaults };
    for (const [key, entry] of Object.entries(next)) merged[key] = entry.value as ConfigValue;
  };

  const apply = (next: { version: number; values: ConfigSnapshot; etag?: string }) => {
    // Requests never overlap, so the last reply is the newest. A lower version is a server restored from a backup.
    version = next.version;
    overlay(next.values);
    etag = next.etag;
    notify();
    void opts.writer.json(opts.cacheKey, () => cache());
  };

  const fetchConfig = async () => {
    const reply = await opts.transport.get("/v1/config", {
      headers: { "x-pulso-config-key": opts.configKey, ...(etag !== undefined ? { "if-none-match": etag } : {}) },
    });
    if (opts.isClosed()) return;
    // 304: the stored ETag already describes the server's version, so the cache keeps answering.
    if (reply.status === 304) return;
    if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
    const body = reply.data;
    if (!isRecord(body) || !isRecord(body.values) || typeof body.version !== "number" || !Number.isFinite(body.version)) {
      throw new Error("invalid config response");
    }
    apply({
      version: body.version,
      values: readValues(body.values),
      ...(typeof reply.etag === "string" ? { etag: reply.etag } : {}),
    });
  };

  /**
   * One request at a time: concurrent refreshes share it. Automatic refreshes (startup, foreground,
   * connectivity, identity) wait at least `throttleMs` since the last attempt; `force` — polling or an
   * explicit `refreshConfig` — skips the wait. A failed attempt throttles too, so being offline never storms.
   */
  const refresh = async (force = false): Promise<void> => {
    await opts.ready();
    if (opts.isClosed()) return;
    if (inflight) return inflight;
    const at = monotonic();
    if (!force && at - lastAttempt < opts.throttleMs) return;
    lastAttempt = at;
    const promise = fetchConfig()
      .catch((e) => opts.log("could not refresh config, using cache", e))
      .finally(() => {
        if (inflight === promise) inflight = null;
      });
    inflight = promise;
    return promise;
  };

  return {
    get: () => values,
    version: () => version,
    getValues: () => merged,
    load(cached) {
      // Corrupt storage is ignored, not thrown: the defaults answer and the next fetch repairs it.
      if (!isRecord(cached) || !isRecord(cached.values)) {
        opts.log("could not use the cached config");
        return;
      }
      overlay(readValues(cached.values));
      version = typeof cached.version === "number" && Number.isFinite(cached.version) && cached.version >= 0 ? cached.version : 0;
      if (typeof cached.etag === "string") etag = cached.etag;
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    clearListeners: () => listeners.clear(),
  };
};

// ───────────────────────── Cache key ─────────────────────────

/** FNV-1a over the identity, so the same app on two servers and two environments never share a cache. */
const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

/**
 * Where a client stores its config: a hash of endpoint, app key and config key. The config key itself —
 * shown once in the dashboard — never lands in storage, in logs or in the URL.
 */
export const configCacheKey = (endpoint: string, appKey: string, configKey: string): string =>
  `pulso:config:${fnv1a(`${endpoint}|${appKey}|${configKey}`)}`;
