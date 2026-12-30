import type { Transport } from "./transport.js";
import type { Writer } from "./storage.js";
import type { Flags, FlagValue } from "./types.js";
import { isRecord } from "./util.js";

export interface FlagContext {
  userId?: string;
  anonymousId?: string;
  platform?: string;
  appVersion?: string;
  [key: string]: string | undefined;
}

const own = (record: Flags, key: string): FlagValue | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** A flag's value, or the explicit `fallback` or default when it is missing or the remote type does not match. */
export const readFlag = (flags: Flags, defaults: Flags, key: string, fallback?: FlagValue): FlagValue | undefined => {
  const fb = fallback === undefined ? own(defaults, key) : fallback;
  const value = own(flags, key);
  if (fb === undefined) return value;
  return value === undefined || typeof value !== typeof fb ? fb : value;
};

export const readEnabled = (flags: Flags, defaults: Flags, key: string, fallback?: boolean): boolean => {
  const fromDefaults = own(defaults, key);
  const fb = fallback ?? (typeof fromDefaults === "boolean" ? fromDefaults : false);
  return readFlag(flags, defaults, key, fb) as boolean;
};

const sameFlags = (a: Flags, b: Flags) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
};

/** A value a server may serve for a flag; anything else comes from a broken reply or cache and is dropped. */
const isFlagValue = (v: unknown): v is FlagValue =>
  typeof v === "boolean" || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** Keeps only the entries whose value has the right shape, so a broken reply or cache cannot poison the store. */
const clean = (record: unknown): Flags => {
  const out: Flags = {};
  if (!isRecord(record)) return out;
  for (const [k, v] of Object.entries(record)) if (isFlagValue(v)) out[k] = v;
  return out;
};

/** Server ETags are 16 characters; a longer string cannot be one and would only fill the cache. */
const cleanEtag = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 64 ? v : undefined);

export const createFlagStore = (opts: {
  defaults: Flags;
  transport: Transport;
  writer: Writer;
  key: string;
  context: () => FlagContext;
  ready: () => Promise<void>;
  isClosed: () => boolean;
  log: (...args: unknown[]) => void;
}) => {
  let flags: Flags = opts.defaults;
  let current: Flags = {};
  let assigned: Flags = {};
  const overrides: Flags = Object.create(null);
  let etag: string | undefined;
  const listeners = new Set<() => void>();
  let inflight: { ctx: string; promise: Promise<void> } | null = null;
  const ctxKey = () => JSON.stringify(opts.context());

  const set = (next: Flags) => {
    current = next;
    const merged = { ...opts.defaults, ...next, ...overrides };
    if (!sameFlags(merged, flags)) flags = merged;
    for (const listener of listeners) {
      try {
        listener();
      } catch (e) {
        opts.log("flag listener failed", e);
      }
    }
  };

  const fetchFlags = async (ctx: string) => {
    try {
      const reply = await opts.transport.post("/v1/flags", { context: opts.context(), etag });
      if (ctxKey() !== ctx || opts.isClosed()) return;
      if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
      const body = reply.data;
      if (!isRecord(body)) throw new Error("invalid flag response");
      if (body.notModified === true) return;
      if (!isRecord(body.flags)) throw new Error("invalid flag response");
      const remote = clean(body.flags);
      etag = cleanEtag(body.etag);
      assigned = remote;
      set(remote);
      await opts.writer.json(opts.key, () => ({ flags: remote, etag, fetchedAt: Date.now(), ctx }));
    } catch (e) {
      opts.log("could not refresh flags, using cache", e);
    }
  };

  /**
   * One request per context. If the context changes meanwhile, another one follows. It waits for `ready`
   * so that the context already includes the stored anonymous ID.
   */
  const refresh = async (): Promise<void> => {
    await opts.ready();
    if (opts.isClosed()) return;
    const ctx = ctxKey();
    if (inflight) return inflight.ctx === ctx ? inflight.promise : inflight.promise.then(refresh);
    const promise = fetchFlags(ctx).finally(() => {
      if (inflight?.promise === promise) inflight = null;
    });
    inflight = { ctx, promise };
    return promise;
  };

  return {
    assigned: (key: string) => (Object.hasOwn(overrides, key) ? undefined : own(assigned, key)),
    simulate(key: string, value?: FlagValue) {
      if (value === undefined) delete overrides[key];
      else overrides[key] = value;
      set(current);
    },
    get: () => flags,
    load(cached: unknown) {
      if (!isRecord(cached) || !isRecord(cached.flags)) return;
      if (cached.ctx !== ctxKey()) return;
      const stored = cleanEtag(cached.etag);
      if (stored !== undefined) etag = stored;
      assigned = clean(cached.flags);
      set(assigned);
    },
    resetEtag() {
      etag = undefined;
      assigned = {};
      for (const key of Object.keys(overrides)) delete overrides[key];
      set({});
      void opts.writer.remove(opts.key);
    },
    refresh,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    clearListeners: () => listeners.clear(),
  };
};
