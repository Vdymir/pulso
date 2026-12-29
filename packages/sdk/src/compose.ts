// A client made of modules. `createPulso` is this with all of them; `createClient` lets the app choose, so what it leaves
// out is neither bundled nor run. The core, the identity, the consent and the connection are shared by every module.
import { type ClientCore, createCore, STORAGE_TIMEOUT_MS } from "./core.js";
import { disabledReason, secretPrefix } from "./disabled.js";
import { clipOptional, LIMITS, safeRecord } from "./sanitize.js";
import type { Consent, Flags, PulsoClient, PulsoEvent, PulsoOptions } from "./types.js";
import { noop, randomId, runtimeGlobals, within } from "./util.js";

const SDK = { name: "pulso-js", version: "0.15.0", language: "typescript", protocol: 1 };

/** What a module may use, and what modules offer to each other. */
export interface ModuleHost {
  readonly core: ClientCore;
  readonly ready: () => Promise<void>;
  flush: (opts?: { keepalive?: boolean }) => Promise<void>;
  /** Reads nothing without the errors module. */
  recentErrors: PulsoClient["getRecentErrors"];
  /** Called with the name of every event the analytics module records. */
  onTrack: (name: string) => void;
}

/** What a module adds to the client. Every hook is optional. */
export interface ModuleHooks<Api> {
  api: Api;
  /** A stored value, read with the identity and handed over before anything is sent. */
  cache?: { key: string; load: (value: unknown) => void };
  /** The stored identity belonged to somebody else. */
  switched?: () => void;
  /** The queue is loaded. `hadState`: whether Pulso ran here before, or null when the storage could not be read. */
  start?: (hadState: boolean | null) => Promise<void> | void;
  /** The client exists and every module is in it. */
  attach?: (client: BaseClient) => void;
  /** Asks the server again: at start, when the person changes and when the app or the connection comes back. */
  refresh?: () => Promise<void>;
  /** The person changed. `rotated`: the previous one signed out, so nothing of theirs may stay. */
  identity?: (rotated: boolean) => void;
  analyticsRevoked?: () => void;
  reporting?: (enabled: boolean) => void;
  foreground?: () => void;
  background?: () => void;
  flush?: () => Promise<void>;
  close?: () => void;
}

/** A part of Pulso: `errors()`, `analytics()`, `performance()`, `flags()` or `feedback()`. */
export interface PulsoModule<Name extends string = string, Api extends object = object> {
  readonly name: Name;
  /** Consents this module acts on. The others stay off, whatever the app grants. */
  readonly consents: readonly (keyof Consent)[];
  readonly options: Partial<PulsoOptions<Flags>>;
  /** What a disabled client does in its place. */
  readonly inert: () => Api;
  readonly setup: (host: ModuleHost) => ModuleHooks<Api>;
}

/** Options that do not belong to a module. */
export type ClientOptions = Pick<
  PulsoOptions<Flags>,
  | "publicKey"
  | "endpoint"
  | "enabled"
  | "app"
  | "deployment"
  | "user"
  | "device"
  | "storage"
  | "fetch"
  | "debug"
  | "compression"
  | "connectivity"
  | "namespace"
  | "redact"
  | "consent"
  | "sessionTimeoutMs"
  | "appState"
  | "anonymousId"
  | "beforeSend"
>;

/** What every client has, with any modules. */
export type BaseClient = Pick<
  PulsoClient,
  | "enabled"
  | "ready"
  | "identify"
  | "reset"
  | "getAnonymousId"
  | "getSessionId"
  | "getConsent"
  | "onConsentChange"
  | "setConsent"
  | "inspect"
  | "clearInspector"
  | "flush"
  | "close"
>;

type Intersect<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never;
/** The client of these modules: only their methods exist. */
export type ModularClient<M extends readonly PulsoModule[]> = BaseClient &
  Intersect<{ [K in keyof M]: M[K] extends PulsoModule<string, infer Api> ? Api : never }[number]>;

export interface ModularOptions<M extends readonly PulsoModule[]> extends ClientOptions {
  modules: M;
  integrations?: readonly ((client: ModularClient<M>) => void | (() => void) | Promise<void | (() => void)>)[];
}

const inertClient = (modules: readonly PulsoModule[]): BaseClient =>
  Object.assign(
    {
      enabled: false,
      ready: Promise.resolve(),
      identify: () => Promise.resolve(),
      reset: () => Promise.resolve(),
      getAnonymousId: () => null,
      getSessionId: () => "",
      getConsent: () => ({ analytics: false, crashes: false, performance: false }),
      onConsentChange: () => noop,
      setConsent: noop,
      flush: () => Promise.resolve(),
      close: noop,
    },
    ...modules.map((module) => module.inert()),
  );

/**
 * Create a client with only the modules the app uses. It has their methods and nothing else: without `analytics()` there
 * is no `track`, and nothing is recorded or requested for it.
 *
 * @example
 * const pulso = createClient({
 *   endpoint: "https://pulso.example.com",
 *   publicKey: "pk_demo",
 *   modules: [errors(), flags({ defaults: { "new-checkout": false } })],
 * });
 */
export function createClient<const M extends readonly PulsoModule[]>(config: ModularOptions<M>): ModularClient<M> {
  const { modules, integrations, ...shared } = config;
  const options: PulsoOptions<Flags> = Object.assign({}, ...modules.map((module) => module.options), shared);
  const reason = disabledReason(options);
  if (reason) {
    if (secretPrefix(options.publicKey)) console.error(`[pulso] disabled: ${reason}`);
    else if (options.debug) console.log(`[pulso] disabled: ${reason}`);
    return inertClient(modules) as ModularClient<M>;
  }
  const core = createCore(options, SDK);
  const { state, storage, writer, transport, keys, log, read, ctx, useAnonymousId } = core;
  const { cleanups, breadcrumbs, queue, sessions, allowedKind, dropAnalytics, emit, base } = core;
  const uses = (consent: keyof Consent) => modules.some((module) => module.consents.includes(consent));
  if (!uses("analytics")) state.analytics = false;
  if (!uses("performance")) state.performanceAllowed = false;
  if (!uses("crashes")) state.reporting = false;

  // ───────── Modules ─────────
  const host: ModuleHost = {
    core,
    ready: () => ready,
    flush: (opts) => flush(opts),
    recentErrors: () => [],
    onTrack: noop,
  };
  const parts = modules.map((module) => module.setup(host));
  const refresh = async () => {
    await Promise.all(parts.map((part) => part.refresh?.() ?? Promise.resolve()));
  };

  // ───────── Startup (no network, deferred so that loading the module stays fast) ─────────
  /** Whether an anonymous ID was stored before this launch, or null when the storage could not be read. */
  let anonymousIdStored: boolean | null = false;
  /** If the storage cannot be read, this launch's ID is not saved, so it never replaces the good one. */
  const loadAnonymousId = async (): Promise<string | null> => {
    if (!useAnonymousId) {
      void writer.remove(keys.anon);
      return null;
    }
    const stored = await within(
      Promise.resolve()
        .then(() => storage.getItem(keys.anon))
        .then((value) => ({ ok: true, value })),
      STORAGE_TIMEOUT_MS,
      { ok: false, value: null as string | null },
    );
    anonymousIdStored = stored.ok ? Boolean(stored.value) : null;
    if (stored.value) return stored.value;
    const created = randomId();
    if (stored.ok) void writer.raw(keys.anon, created);
    return created;
  };

  const ready: Promise<void> = (async () => {
    await Promise.resolve();
    const [storedSession, anon, owner, caches] = await Promise.all([
      read(keys.session),
      loadAnonymousId(),
      read(keys.owner),
      Promise.all(parts.map((part) => (part.cache ? read(part.cache.key) : Promise.resolve(null)))),
    ]);
    // Earlier Pulso state on the device: without it, a launch with no stored version is a new install.
    const hadState =
      anonymousIdStored === null
        ? null
        : anonymousIdStored || storedSession !== null || owner !== null || caches.some((value) => value !== null);
    const switched = typeof owner === "string" && owner !== state.userId;
    if (switched) for (const part of parts) part.switched?.();
    state.anonymousId = switched && useAnonymousId ? randomId() : anon;
    if (switched && state.anonymousId) void writer.raw(keys.anon, state.anonymousId);
    void writer.json(keys.owner, () => state.userId);
    parts.forEach((part, i) => part.cache?.load(caches[i]));
    const provisional = sessions.load(switched ? null : storedSession);
    // Events created before loading had no anonymousId and maybe a provisional sessionId.
    queue.patch((e) => ({
      ...e,
      ...(provisional && e.sessionId === provisional ? { sessionId: sessions.id } : {}),
      ...(state.anonymousId && !e.anonymousId ? { anonymousId: state.anonymousId } : {}),
    }));
    await queue.load();
    for (const part of parts) await part.start?.(hadState);
  })().catch((e) => log("could not read the cache", e));

  // ───────── Connection ─────────
  const network = (connected: boolean) => {
    if (state.closed) return;
    const changed = state.online !== connected;
    state.online = connected;
    queue.setPaused(!state.online);
    if (changed && state.online) {
      void refresh();
      void ready.then(() => client.flush());
    }
  };
  network(state.online);
  const window = (globalThis as unknown as { window?: Partial<EventTarget> }).window;
  if (options.connectivity) cleanups.push(options.connectivity(network));
  // React Native has a `window` without events. There the queue retries on its own unless `connectivity` is set.
  else if (window?.addEventListener) {
    const up = () => network(true),
      down = () => network(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    cleanups.push(() => {
      window.removeEventListener?.("online", up);
      window.removeEventListener?.("offline", down);
    });
  }
  void refresh();

  // ───────── Lifecycle (background and foreground) ─────────
  const onBackground = () => {
    for (const part of parts) part.background?.();
    sessions.background();
    void queue.flush(true);
  };
  const onForeground = () => {
    sessions.foreground();
    void refresh();
    for (const part of parts) part.foreground?.();
  };
  if (options.appState) {
    const sub = options.appState.addEventListener("change", (next) => {
      if (next === "active") onForeground();
      else if (next === "background") onBackground();
    });
    cleanups.push(() => sub?.remove());
  } else {
    const g = runtimeGlobals();
    const doc = g.document;
    if (doc?.addEventListener) {
      const onVisibility = () => (doc.visibilityState === "hidden" ? onBackground() : onForeground());
      doc.addEventListener("visibilitychange", onVisibility);
      cleanups.push(() => doc.removeEventListener("visibilitychange", onVisibility));
    }
  }

  const flush = async (opts: { keepalive?: boolean } = {}) => {
    if (!opts.keepalive) await ready;
    await queue.flush(opts.keepalive);
    if (opts.keepalive) return;
    for (const part of parts) await part.flush?.();
  };

  // ───────── Identity and consent ─────────
  const consentListeners = new Set<(value: Consent) => void>();
  const notifyConsent = () => {
    for (const listener of consentListeners) {
      try {
        listener(client.getConsent());
      } catch (e) {
        log("consent listener failed", e);
      }
    }
  };
  const setAnalytics = (enabled: boolean) => {
    if (enabled === state.analytics || !uses("analytics")) return;
    state.analytics = enabled;
    if (!enabled) {
      dropAnalytics();
      breadcrumbs.clear();
      state.history = [];
      for (const part of parts) part.analyticsRevoked?.();
    } else if (state.anonymousId) sessions.rotate();
    notifyConsent();
  };
  const setErrorReporting = (enabled: boolean) => {
    if (enabled === state.reporting || state.closed || !uses("crashes")) return;
    state.reporting = enabled;
    for (const part of parts) part.reporting?.(enabled);
    if (!enabled) {
      state.history = [];
      queue.clear((e: PulsoEvent) => e.kind === "error");
    }
    notifyConsent();
  };
  let identityRevision = 0;
  const rotateIdentity = () => {
    state.userId = null;
    state.history = [];
    breadcrumbs.clear();
    state.superProps = {};
    if (useAnonymousId) {
      state.anonymousId = randomId();
      void writer.raw(keys.anon, state.anonymousId);
    }
    void writer.json(keys.owner, () => state.userId);
    sessions.rotate();
    for (const part of parts) part.identity?.(true);
  };

  const own: BaseClient & Pick<PulsoClient, "setAnalytics" | "setErrorReporting"> = {
    enabled: true,
    ...(options.debug
      ? {
          clearInspector: () => {
            state.history = [];
          },
          inspect: () => ({
            session: sessions.id,
            user: state.userId,
            ...(ctx.appVersion !== undefined ? { version: ctx.appVersion } : {}),
            ...(typeof state.superProps.premium === "boolean" ? { premium: state.superProps.premium } : {}),
            pending: queue.size,
            sent: state.sent,
            events: state.history,
            online: state.online,
          }),
        }
      : {}),
    ready,

    identify: async (id, traits) => {
      const next = clipOptional(id, LIMITS.userId) ?? null;
      const revision = ++identityRevision;
      if (state.userId && next !== state.userId) {
        await ready;
        if (state.closed || revision !== identityRevision) return;
        rotateIdentity();
        if (!next) return refresh();
      }
      const changed = next !== state.userId;
      state.userId = next;
      if (changed) for (const part of parts) part.identity?.(false);
      const safeTraits = safeRecord(traits);
      if (next && (changed || safeTraits)) {
        await ready;
        if (state.closed || revision !== identityRevision) return;
        void writer.json(keys.owner, () => state.userId);
        emit({ ...base(), kind: "identify", ...(safeTraits ? { traits: safeTraits } : {}) });
      }
      if (!changed) return;
      return refresh();
    },
    reset: async () => {
      const revision = ++identityRevision;
      await ready;
      if (state.closed || revision !== identityRevision) return;
      rotateIdentity();
      return refresh();
    },
    getAnonymousId: () => state.anonymousId,
    getSessionId: () => sessions.id,

    getConsent: () => ({
      analytics: state.analytics,
      crashes: state.reporting,
      performance: state.analytics && state.performanceAllowed,
    }),
    onConsentChange: (listener) => {
      consentListeners.add(listener);
      return () => {
        consentListeners.delete(listener);
      };
    },
    setConsent: (changes) => {
      if (changes.analytics !== undefined) setAnalytics(changes.analytics);
      if (changes.crashes !== undefined) setErrorReporting(changes.crashes);
      if (changes.performance !== undefined && uses("performance")) {
        state.performanceAllowed = changes.performance;
        notifyConsent();
      }
      queue.clear((e) => !allowedKind(e));
      state.history = [];
      breadcrumbs.clear();
    },
    ...(uses("analytics") ? { setAnalytics } : {}),
    ...(uses("crashes") ? { setErrorReporting } : {}),

    flush,
    close: () => {
      if (state.closed) return;
      state.closed = true;
      for (const c of cleanups)
        try {
          c();
        } catch (e) {
          log("cleanup failed", e);
        }
      queue.close();
      for (const part of parts) part.close?.();
      consentListeners.clear();
      transport.close();
    },
  } as BaseClient & Pick<PulsoClient, "setAnalytics" | "setErrorReporting">;
  const client = Object.assign(own, ...parts.map((part) => part.api)) as ModularClient<M>;
  for (const part of parts) part.attach?.(client);

  for (const setup of integrations ?? []) {
    void ready
      .then(async () => {
        if (state.closed) return;
        const dispose = await setup(client);
        if (dispose) {
          if (state.closed) dispose();
          else cleanups.push(dispose);
        }
      })
      .catch((e) => log("integration unavailable", e));
  }
  return client;
}
