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

/** Valor de un flag: `fallback` explícito o el de `defaults`; si el tipo remoto no coincide, el fallback. */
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
        opts.log("un listener de flags lanzó un error", e);
      }
    }
  };

  const fetchFlags = async (ctx: string) => {
    try {
      const reply = await opts.transport.post("/v1/flags", { context: opts.context(), etag });
      if (ctxKey() !== ctx || opts.isClosed()) return;
      if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
      const body = reply.data;
      if (!isRecord(body)) throw new Error("respuesta de flags no válida");
      if (body.notModified === true) return;
      if (!isRecord(body.flags)) throw new Error("respuesta de flags no válida");
      const remote = body.flags as Flags;
      etag = typeof body.etag === "string" ? body.etag : undefined;
      assigned = remote;
      set(remote);
      await opts.writer.json(opts.key, () => ({ flags: remote, etag, fetchedAt: Date.now(), ctx }));
    } catch (e) {
      opts.log("no se pudieron refrescar los flags; se usa la caché", e);
    }
  };

  /**
   * Una petición por contexto; si el contexto cambia a mitad, se encadena otra. Espera a `ready`
   * para que el contexto ya incluya el id anónimo guardado.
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
      if (typeof cached.etag === "string") etag = cached.etag;
      assigned = cached.flags as Flags;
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
