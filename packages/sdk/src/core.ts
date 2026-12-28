// What every feature of the client shares: the configuration, the app context, identity and consent, the event queue and
// the sessions. `compose.ts` creates one core and passes it to each module.
import { deploymentContext } from "./deployment.js";
import { createBreadcrumbs } from "./errors.js";
import { redact } from "./privacy.js";
import { PersistentQueue } from "./queue.js";
import { clipOptional, LIMITS, safeRecord } from "./sanitize.js";
import { createSessions } from "./session.js";
import { createWriter, defaultStorage, readJson } from "./storage.js";
import { classify, createTransport } from "./transport.js";
import type { EventContext, FetchLike, Flags, Props, PulsoEvent, PulsoOptions } from "./types.js";
import { detectPlatform, randomId, within } from "./util.js";

const MAX_QUEUE = 500;
const BATCH_SIZE = 50;
const FLUSH_DELAY_MS = 5_000;
const PERSIST_DELAY_MS = 1_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
const KEEPALIVE_MAX_BYTES = 60_000;
/** A storage read that never answers must not keep the client from starting. */
export const STORAGE_TIMEOUT_MS = 4_000;
const SESSION_TIMEOUT_MS = 30 * 60_000;

/** When the queue overflows, analytics are dropped before errors. */
const priority = (e: PulsoEvent): number => {
  if (e.kind === "error") return e.fatal ? 4 : 3;
  if (e.kind === "session_start" || e.kind === "alias" || e.kind === "identify") return 2;
  if (e.kind === "track" || e.kind === "screen") return 1;
  return 0;
};

/** Values that change while the client runs. */
export interface ClientState {
  userId: string | null;
  anonymousId: string | null;
  /** Consent. `performanceAllowed` only counts while `analytics` is on. */
  analytics: boolean;
  performanceAllowed: boolean;
  reporting: boolean;
  superProps: Props;
  online: boolean;
  closed: boolean;
  /** Last events, kept only for the inspector (`debug`). */
  history: PulsoEvent[];
  sent: number;
}

export type ClientCore = ReturnType<typeof createCore>;

export const createCore = (options: PulsoOptions<Flags>, sdk: Record<string, string | number>) => {
  const publicKey = (options.publicKey as string).trim();
  const endpoint = (options.endpoint as string).trim().replace(/\/+$/, "");
  const storage = options.storage ?? defaultStorage();
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const log = (...args: unknown[]) => {
    if (options.debug) console.log("[pulso]", ...args);
  };
  const writer = createWriter(storage, log);
  const browser = globalThis as unknown as { navigator?: { onLine?: boolean } };
  const transport = createTransport({
    endpoint,
    publicKey,
    ...(options.compression !== undefined ? { compression: options.compression } : {}),
    fetch: (...args) => (state.online ? doFetch(...args) : Promise.reject(new Error("offline"))),
  });
  const ns = options.namespace ? `pulso:${options.namespace}:${publicKey}` : `pulso:${publicKey.slice(0, 16)}`;
  const keys = {
    flags: `${ns}:flags`,
    queue: `${ns}:queue`,
    emergency: `${ns}:emergency`,
    anon: `${ns}:anon`,
    feedback: `${ns}:feedback`,
    session: `${ns}:session`,
    owner: `${ns}:owner`,
    version: `${ns}:version`,
    surveyOutbox: `${ns}:surveys`,
    surveysDone: `${ns}:surveys:done`,
  };

  // ───────── Context ─────────
  const app = options.app ?? {};
  const ctx: EventContext = deploymentContext(options.deployment);
  const platform = clipOptional(app.platform, LIMITS.context) ?? detectPlatform();
  ctx.platform = platform;
  const ctxFields = {
    appVersion: app.version,
    buildNumber: app.buildNumber,
    updateId: app.updateId,
    runtimeVersion: app.runtimeVersion,
    channel: app.channel,
  };
  for (const [k, v] of Object.entries(ctxFields)) {
    const value = clipOptional(v, LIMITS.context);
    if (value) ctx[k as keyof EventContext] = value;
  }
  const device = options.redact === false ? safeRecord(options.device) : redact(safeRecord(options.device) ?? {});
  const useAnonymousId = options.anonymousId !== false;

  const state: ClientState = {
    userId: clipOptional(options.user?.id, LIMITS.userId) ?? null,
    anonymousId: null,
    analytics: options.consent?.analytics ?? options.analytics !== false,
    performanceAllowed: options.consent?.performance ?? true,
    reporting: options.consent?.crashes ?? options.reportErrors !== false,
    superProps: {},
    online: browser.navigator?.onLine !== false,
    closed: false,
    history: [],
    sent: 0,
  };
  const initAt = Date.now();
  const cleanups: (() => void)[] = [];
  const breadcrumbs = createBreadcrumbs(options.maxBreadcrumbs ?? 30);

  // ───────── Event queue ─────────
  const queue: PersistentQueue<PulsoEvent> = new PersistentQueue<PulsoEvent>({
    storage,
    writer,
    key: keys.queue,
    emergencyKey: keys.emergency,
    maxItems: MAX_QUEUE,
    batchSize: BATCH_SIZE,
    flushDelayMs: FLUSH_DELAY_MS,
    persistDelayMs: PERSIST_DELAY_MS,
    retryBaseMs: RETRY_BASE_MS,
    retryMaxMs: RETRY_MAX_MS,
    keepaliveMaxBytes: KEEPALIVE_MAX_BYTES,
    priority,
    restore: (e) => {
      if (allowedKind(e)) return detach(e);
      noteDropped(e);
      return null;
    },
    send: async (events, keepalive) => {
      const result = classify(await transport.post("/v1/ingest", { device, events, sdk }, { keepalive }));
      if (result === "sent") state.sent += events.length;
      return result;
    },
    log,
    holdMs: () => transport.pausedMs(),
  });

  const allowedKind = (e: PulsoEvent) =>
    e.kind === "error" ? state.reporting : state.analytics && (e.kind !== "perf" || state.performanceAllowed);

  /** Sessions whose start was dropped from the queue, so the server does not know them. */
  const unstarted = new Set<string>();
  const noteDropped = (e: PulsoEvent) => {
    if (e.kind === "session_start" && e.sessionId) unstarted.add(e.sessionId);
  };
  /** An error alone would create its session on the server, and crash-free rates would only count launches with errors. */
  const detach = (e: PulsoEvent): PulsoEvent => {
    if (!e.sessionId || !unstarted.has(e.sessionId)) return e;
    const { sessionId: _, ...rest } = e;
    return rest;
  };
  /** Drops the queued analytics when consent is revoked. Errors stay. */
  const dropAnalytics = () => {
    queue.clear((e) => {
      noteDropped(e);
      return e.kind !== "error";
    });
    queue.patch(detach);
    queue.clear(() => false); // Deletes nothing: saves the patched errors.
  };

  const emit = (event: PulsoEvent, opts: { urgent?: boolean } = {}) => {
    if (state.closed || !allowedKind(event)) return;
    let final: PulsoEvent | null = event;
    if (options.beforeSend) {
      try {
        final = options.beforeSend(event);
      } catch (e) {
        log("beforeSend failed. Event dropped", e);
        return;
      }
    }
    if (final && allowedKind(final)) {
      try {
        const safe = options.redact === false ? final : redact(final);
        queue.push(safe, opts);
        if (options.debug) state.history = [...state.history.slice(-49), redact(safe)];
      } catch {
        log("event cannot be serialized");
      }
    }
  };

  const base = () => ({
    id: randomId(),
    ts: Date.now(),
    // Without analytics no session is reported, so errors do not name one either.
    ...(state.analytics ? { sessionId: sessions.id } : {}),
    ...(state.userId ? { userId: state.userId } : {}),
    ...(state.anonymousId ? { anonymousId: state.anonymousId } : {}),
    ctx,
  });

  // ───────── Sessions ─────────
  const sessions = createSessions({
    timeoutMs: options.sessionTimeoutMs ?? SESSION_TIMEOUT_MS,
    key: keys.session,
    writer,
    onStart: (s) => {
      emit({ ...base(), sessionId: s.id, ts: s.startedAt, kind: "session_start" });
    },
    onProgress: (s, durationMs) => {
      emit({ ...base(), sessionId: s.id, kind: "session_end", durationMs });
    },
  });

  return {
    options,
    state,
    endpoint,
    storage,
    writer,
    transport,
    keys,
    log,
    /** Reads a stored JSON value, or null when it is missing or the storage does not answer in time. */
    read: (key: string) => within(readJson(storage, key), STORAGE_TIMEOUT_MS, null),
    platform,
    ctx,
    device,
    useAnonymousId,
    initAt,
    cleanups,
    breadcrumbs,
    queue,
    sessions,
    allowedKind,
    dropAnalytics,
    emit,
    base,
  };
};
