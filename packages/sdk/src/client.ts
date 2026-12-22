import { CAMPAIGN_EVENT, cleanCampaign } from "./campaign.js";
import { createBreadcrumbs, createRateLimiter, errorFields, isIgnored } from "./errors.js";
import type { createFeedback } from "./feedback.js";
import type { createSurveys, SurveyIdentity, SurveyKind } from "./surveys.js";
import { createFlagStore, type FlagContext, readEnabled, readFlag } from "./flags.js";
import { installGlobalHandlers } from "./handlers.js";

import { PersistentQueue } from "./queue.js";
import { clip, clipOptional, LIMITS, reservedProps, safeAttrs, safeRecord } from "./sanitize.js";
import { redact } from "./privacy.js";
import { createSessions } from "./session.js";
import { createWriter, defaultStorage, readJson } from "./storage.js";
import { classify, createTransport, PulsoClosedError, PulsoDisabledError } from "./transport.js";
import type {
  FetchLike,
  Attrs,
  AutocaptureOptions,
  CaptureOptions,
  EventContext,
  FeedbackKind,
  FeedbackPayload,
  Flags,
  FlagValue,
  Props,
  PulsoClient,
  PulsoEvent,
  PulsoOptions,
  RegisteredFlags,
  RequestSpan,
  Span,
  SpanParent,
  SpanStatus,
  Survey,
  SurveyAnswers,
  SurveyOutcomeStatus,
} from "./types.js";
import { allowsPropagation, formatTraceparent, hexId, parseTraceparent, type TraceContext } from "./trace.js";
import { normalizeUrl } from "./url.js";
import { detectPlatform, isRecord, monotonic, noop, randomId, runtimeGlobals, unref, within } from "./util.js";

const MAX_QUEUE = 500;
const BATCH_SIZE = 50;
const FLUSH_DELAY_MS = 5_000;
const PERSIST_DELAY_MS = 1_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
const KEEPALIVE_MAX_BYTES = 60_000;
/** Una lectura del storage que no responde no puede dejar el cliente sin arrancar. */
const STORAGE_TIMEOUT_MS = 4_000;
/** El mismo error repetido en menos de esto se cuenta una vez (p. ej. uno por frame). */
const REPEAT_WINDOW_MS = 1_000;
const RECENT_ERRORS = 5;
const SESSION_TIMEOUT_MS = 30 * 60_000;

/** Al desbordar la cola se descarta antes la analítica que los errores. */
const priority = (e: PulsoEvent): number => {
  if (e.kind === "error") return e.fatal ? 4 : 3;
  if (e.kind === "session_start" || e.kind === "alias" || e.kind === "identify") return 2;
  if (e.kind === "track" || e.kind === "screen") return 1;
  return 0;
};

const disabledReason = (o: PulsoOptions<Flags>): string | null => {
  if (o.enabled === false) return "enabled: false";
  if (!o.endpoint?.trim()) return "missing endpoint";
  const key = o.publicKey?.trim();
  if (!key) return "missing publicKey";
  const secret = secretPrefix(key);
  if (secret) return `publicKey contains a secret (${secret}…). Use the app's public key (pk_…) instead`;
  return null;
};

/**
 * Credentials that must never ship inside an app: API tokens, the RevenueCat webhook authorization and
 * secret keys. Anything bundled into a client can be extracted by its users.
 */
const SECRET_PREFIXES = ["sk_", "pat_", "rcw_", "Bearer "];
const secretPrefix = (key: string | null | undefined) => SECRET_PREFIXES.find((prefix) => key?.trim().startsWith(prefix));

const rejectDisabled = () => Promise.reject(new PulsoDisabledError());
const ignored = (): Promise<SurveyOutcomeStatus> => Promise.resolve("ignored");

/** Cliente inerte con la misma API: flags = defaults, sin red, sin storage, sin handlers. */
const createDisabledClient = <F extends Flags>(defaults: Flags): PulsoClient<F> => {
  const span: Span = { end: () => 0, traceId: "", spanId: "", traceparent: "", child: () => span };
  const request: RequestSpan = { ...span, headers: {}, end: () => 0 };
  return {
    enabled: false,
    ready: Promise.resolve(),
    getFlag: ((key: string, fallback?: FlagValue) => readFlag(defaults, defaults, key, fallback)) as PulsoClient<F>["getFlag"],
    isEnabled: (key, fallback) => readEnabled(defaults, defaults, key, fallback),
    getAssignment: () => undefined,
    getFlags: () => defaults,
    subscribe: () => noop,
    refreshFlags: () => Promise.resolve(),
    identify: () => Promise.resolve(),
    reset: () => Promise.resolve(),
    getAnonymousId: () => null,
    getSessionId: () => "",
    linkRevenueCat: noop,
    track: noop,
    trackCampaign: noop,
    screenDuration: noop,
    screen: noop,
    setSuperProperties: noop,
    getConsent: () => ({ analytics: false, crashes: false, performance: false }),
    onConsentChange: () => noop,
    setConsent: noop,
    setAnalytics: noop,
    captureNativeCrash: noop,
    captureException: noop,
    captureMessage: noop,
    addBreadcrumb: noop,
    setErrorReporting: noop,
    getRecentErrors: () => [],
    startSpan: () => span,
    beginSpan: () => span,
    startScreenLoad: () => span,
    startRequest: () => request,
    measure: async (_name, fn) => fn(),
    markAppReady: noop,
    recordMetric: noop,
    sendFeedback: rejectDisabled,
    requestFeature: rejectDisabled,
    reportBug: rejectDisabled,
    pendingFeedback: () => 0,
    surveys: () => Promise.resolve([]),
    onSurvey: () => noop,
    surveyShown: ignored,
    dismissSurvey: ignored,
    completeSurvey: ignored,
    pendingSurveyResponses: () => 0,
    flush: () => Promise.resolve(),
    close: noop,
  };
};

/**
 * Create a Pulso client without blocking startup.
 * Flags use defaults first, then cached values and a background network refresh.
 * Analytics, sessions, performance and errors share a persistent batch queue.
 * Failed deliveries retry with exponential backoff.
 * Global handlers capture unhandled errors on the web, React Native and Node.js.
 * Invalid configuration returns a disabled client with the same API.
 */
export function createPulso<F extends Flags = RegisteredFlags>(options: PulsoOptions<F>): PulsoClient<F> {
  const defaults = { ...options.defaults } as Flags;
  const reason = disabledReason(options);
  if (reason) {
    if (secretPrefix(options.publicKey)) console.error(`[pulso] disabled: ${reason}`);
    else if (options.debug) console.log(`[pulso] disabled: ${reason}`);
    return createDisabledClient<F>(defaults);
  }

  const publicKey = (options.publicKey as string).trim();
  const endpoint = (options.endpoint as string).trim().replace(/\/+$/, "");
  const storage = options.storage ?? defaultStorage();
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const log = (...args: unknown[]) => {
    if (options.debug) console.log("[pulso]", ...args);
  };
  const writer = createWriter(storage, log);
  const browser = globalThis as unknown as { navigator?: { onLine?: boolean }; window?: EventTarget };
  const window = browser.window;
  let online = browser.navigator?.onLine !== false;
  const transport = createTransport({
    endpoint,
    publicKey,
    ...(options.compression !== undefined ? { compression: options.compression } : {}),
    fetch: (...args) => (online ? doFetch(...args) : Promise.reject(new Error("offline"))),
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

  // ───────── Contexto ─────────
  const app = options.app ?? {};
  const ctx: EventContext = {};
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

  let userId: string | null = clipOptional(options.user?.id, LIMITS.userId) ?? null;
  let anonymousId: string | null = null;
  let analytics = options.consent?.analytics ?? options.analytics !== false;
  let performanceAllowed = options.consent?.performance ?? true;
  let reporting = options.consent?.crashes ?? options.reportErrors !== false;
  let superProps: Props = {};
  let recentErrors: { type: string; message: string; ts: number }[] = [];
  let lastError: { type: string; message: string; stack: string | undefined; ts: number } | null = null;
  let appReadyMarked = false;
  let closed = false;
  const initAt = Date.now();
  const cleanups: (() => void)[] = [];
  const breadcrumbs = createBreadcrumbs(options.maxBreadcrumbs ?? 30);
  const allowError = createRateLimiter(options.maxErrorsPerMinute ?? 30);
  const errorSampleRate = options.errorSampleRate ?? 1;
  const perfSampleRate = options.performance?.sampleRate ?? 1;
  const ignore = options.ignoreErrors ?? [];

  // ───────── Cola de eventos ─────────
  let history: PulsoEvent[] = [];
  let sent = 0;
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
    restore: (e) => (allowedKind(e) ? e : null),
    send: async (events, keepalive) => {
      const result = classify(
        await transport.post(
          "/v1/ingest",
          { device, events, sdk: { name: "pulso-js", version: "0.9.0", language: "typescript", protocol: 1 } },
          { keepalive },
        ),
      );
      if (result === "sent") sent += events.length;
      return result;
    },
    log,
    holdMs: () => transport.pausedMs(),
  });

  const allowedKind = (e: PulsoEvent) =>
    e.kind === "error" ? reporting : analytics && (e.kind !== "perf" || performanceAllowed);

  const emit = (event: PulsoEvent, opts: { urgent?: boolean } = {}) => {
    if (closed || !allowedKind(event)) return;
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
        if (options.debug) history = [...history.slice(-49), redact(safe)];
      } catch {
        log("event cannot be serialized");
      }
    }
  };

  const base = () => ({
    id: randomId(),
    ts: Date.now(),
    sessionId: sessions.id,
    ...(userId ? { userId } : {}),
    ...(anonymousId ? { anonymousId } : {}),
    ctx,
  });

  // ───────── Sesiones ─────────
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

  // ───────── Flags ─────────
  const flagContext = (): FlagContext => {
    const c: FlagContext = {};
    if (userId) c.userId = userId;
    if (anonymousId) c.anonymousId = anonymousId;
    for (const [k, v] of Object.entries(ctx)) if (v) c[k] = v;
    return c;
  };
  const flagStore = createFlagStore({
    defaults,
    transport,
    writer,
    key: keys.flags,
    context: flagContext,
    ready: () => ready,
    isClosed: () => closed,
    log,
  });

  // ───────── Feedback ─────────
  type Feedback = ReturnType<typeof createFeedback>;
  let feedback: Feedback | undefined;
  let loadingFeedback: Promise<Feedback> | undefined;
  const getFeedback = () =>
    (loadingFeedback ??= import("./feedback.js")
      .then((module) => {
        if (closed) throw new PulsoClosedError();
        return (feedback = module.createFeedback({
          transport,
          storage,
          writer,
          key: keys.feedback,
          isClosed: () => closed,
          log,
        }));
      })
      .catch((error) => {
        loadingFeedback = undefined;
        throw error;
      }));

  // ───────── Autocapture ─────────
  const autocapture = options.autocapture;
  const autocaptures = (key: keyof AutocaptureOptions) =>
    autocapture === true || (typeof autocapture === "object" && autocapture?.[key] === true);
  // An app lifecycle exists only where the app passes React Native's AppState: never on the web.
  const lifecycle = autocaptures("lifecycle") && options.appState !== undefined;
  /** Reserved autocapture events carry only their own props: never super properties or URLs. */
  const trackAuto = (name: string, props: Props = {}) => {
    const rate = options.eventSampleRates?.[name];
    if (typeof rate === "number" && Math.random() >= rate) return;
    if (!analytics || closed) return;
    sessions.touch();
    emit({ ...base(), kind: "track", name, ...(Object.keys(props).length > 0 ? { props } : {}) });
    breadcrumbs.add("track", name);
    triggerSurveys(name);
  };
  let lifecycleStarted = false;
  let opened = false;
  let inBackground = false;
  const appOpened = () => {
    trackAuto("app_opened", { fromBackground: opened });
    opened = true;
  };
  /** Compare the stored version and build with the current ones, then store the current ones. */
  const detectInstall = (stored: unknown, hadState: boolean) => {
    const version = ctx.appVersion;
    if (!version) return;
    const build = ctx.buildNumber ?? null;
    if (isRecord(stored) && typeof stored.version === "string") {
      const previousBuild = typeof stored.build === "string" ? stored.build : null;
      if (stored.version !== version || previousBuild !== build) {
        trackAuto("app_updated", reservedProps({ version, build, previousVersion: stored.version, previousBuild }));
      }
    } else if (!hadState) trackAuto("app_installed", reservedProps({ version, build }));
    void writer.json(keys.version, () => ({ version, build }));
  };
  /** Once per launch, after the storage is read: install or update first, then the cold `app_opened`. */
  const startLifecycle = (storedVersion: unknown, hadState: boolean | null) => {
    if (!lifecycle || lifecycleStarted || closed) return;
    lifecycleStarted = true;
    if (hadState !== null) detectInstall(storedVersion, hadState);
    if (options.appState?.currentState === "background") inBackground = true;
    if (!inBackground) appOpened();
  };

  // ───────── Surveys (loaded on first use, like feedback) ─────────
  type Surveys = ReturnType<typeof createSurveys>;
  let surveyStore: Surveys | undefined;
  let loadingSurveys: Promise<Surveys> | undefined;
  const surveyListeners = new Set<(survey: Survey) => void>();
  const surveysAllowed = () => analytics && !closed;
  const surveyIdentity = (): SurveyIdentity => ({
    platform,
    ...(ctx.appVersion !== undefined ? { appVersion: ctx.appVersion } : {}),
    ...(userId ? { userId } : {}),
    ...(anonymousId ? { anonymousId } : {}),
  });
  const getSurveys = () =>
    (loadingSurveys ??= import("./surveys.js")
      .then((module) => {
        if (closed) throw new PulsoClosedError();
        return (surveyStore = module.createSurveys({
          transport,
          writer,
          read,
          outboxKey: keys.surveyOutbox,
          doneKey: keys.surveysDone,
          ready: () => ready,
          allowed: surveysAllowed,
          identity: surveyIdentity,
          sessionId: () => sessions.id,
          maxAgeMs: options.refreshIntervalMs && options.refreshIntervalMs > 0 ? options.refreshIntervalMs : 5 * 60_000,
          listeners: () => surveyListeners,
          log,
        }));
      })
      .catch((error) => {
        loadingSurveys = undefined;
        throw error;
      }));
  /** Survey triggers never block or delay `track`. */
  const triggerSurveys = (name: string) => {
    if (surveyListeners.size === 0) return;
    void getSurveys()
      .then((store) => store.trigger(name))
      .catch((e) => log("could not check survey triggers", e));
  };
  const recordSurvey = async (kind: SurveyKind, surveyId: string, answers?: SurveyAnswers): Promise<SurveyOutcomeStatus> => {
    const ts = Date.now();
    if (!surveysAllowed()) return "ignored";
    if (typeof surveyId !== "string" || !surveyId) {
      log("survey outcome without a survey ID, ignored");
      return "ignored";
    }
    try {
      const store = await getSurveys();
      return await store.record(kind, surveyId, answers === undefined ? undefined : { ...answers }, ts);
    } catch (e) {
      log("could not record the survey outcome", e);
      return "ignored";
    }
  };

  // ───────── Arranque (sin red; diferido para no alargar la carga del módulo) ─────────
  const read = (key: string) => within(readJson(storage, key), STORAGE_TIMEOUT_MS, null);
  /** Whether an anonymous ID was stored before this launch, or null when the storage could not be read. */
  let anonymousIdStored: boolean | null = false;
  /** Si el storage falla al leer, el id de esta sesión no se guarda: así no pisa el bueno. */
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
    const [cachedFlags, storedSession, anon, owner, storedVersion] = await Promise.all([
      read(keys.flags),
      read(keys.session),
      loadAnonymousId(),
      read(keys.owner),
      lifecycle ? read(keys.version) : null,
    ]);
    // Earlier Pulso state on the device: without it, a launch with no stored version is a new install.
    const hadState =
      anonymousIdStored === null ? null : anonymousIdStored || cachedFlags !== null || storedSession !== null || owner !== null;
    const switched = typeof owner === "string" && owner !== userId;
    // Another person: the surveys the previous one completed or dismissed may be offered again.
    if (switched) void writer.remove(keys.surveysDone);
    anonymousId = switched && useAnonymousId ? randomId() : anon;
    if (switched && anonymousId) void writer.raw(keys.anon, anonymousId);
    void writer.json(keys.owner, () => userId);
    flagStore.load(cachedFlags);
    const provisional = sessions.load(switched ? null : storedSession);
    // Los eventos creados antes de cargar no tenían anonymousId y quizá un sessionId provisional.
    queue.patch((e) => ({
      ...e,
      ...(provisional && e.sessionId === provisional ? { sessionId: sessions.id } : {}),
      ...(anonymousId && !e.anonymousId ? { anonymousId } : {}),
    }));
    await queue.load();
    startLifecycle(storedVersion, hadState);
    const pendingFeedback = await read(keys.feedback);
    if (!closed && Array.isArray(pendingFeedback) && pendingFeedback.length) {
      await within(
        getFeedback().then((f) => f.load()),
        STORAGE_TIMEOUT_MS,
        undefined,
      );
    }
    const pendingSurveys = await read(keys.surveyOutbox);
    // The outbox loads in the background once `ready` resolves, and `flush` waits for it.
    if (!closed && analytics && Array.isArray(pendingSurveys) && pendingSurveys.length) {
      await within(getSurveys().then(noop), STORAGE_TIMEOUT_MS, undefined);
    }
  })().catch((e) => log("could not read the cache", e));

  const network = (connected: boolean) => {
    if (closed) return;
    const changed = online !== connected;
    online = connected;
    queue.setPaused(!online);
    if (changed && online) {
      void flagStore.refresh();
      void ready.then(() => client.flush());
    }
  };
  network(online);
  if (options.connectivity) cleanups.push(options.connectivity(network));
  else if (window) {
    const up = () => network(true),
      down = () => network(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    cleanups.push(() => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    });
  }
  void flagStore.refresh();
  const interval = options.refreshIntervalMs ?? 5 * 60_000;
  if (interval > 0) {
    const timer = unref(setInterval(() => void flagStore.refresh(), interval));
    cleanups.push(() => clearInterval(timer));
  }

  // ───────── Ciclo de vida (segundo plano / primer plano) ─────────
  const onBackground = () => {
    sessions.background();
    void queue.flush(true);
  };
  const onForeground = () => {
    sessions.foreground();
    void flagStore.refresh();
  };
  if (options.appState) {
    const sub = options.appState.addEventListener("change", (state) => {
      if (state === "active") {
        onForeground();
        if (lifecycle && inBackground) {
          inBackground = false;
          if (lifecycleStarted) appOpened();
        }
      } else if (state === "background") {
        if (lifecycle && !inBackground) {
          inBackground = true;
          if (opened) trackAuto("app_backgrounded");
        }
        onBackground();
      }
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

  // ───────── Errores ─────────
  const captureException = (error: unknown, opts: CaptureOptions = {}) => {
    if (!reporting || closed) return;
    try {
      const fields = errorFields(error, opts);
      if (isIgnored(fields.message, ignore)) return;
      const t = Date.now();
      // El mismo error repetido (uno por frame) se cuenta una vez.
      if (
        lastError &&
        t - lastError.ts < REPEAT_WINDOW_MS &&
        lastError.type === fields.type &&
        lastError.message === fields.message &&
        lastError.stack === fields.stack &&
        !fields.fatal
      )
        return;
      lastError = { type: fields.type, message: fields.message, stack: fields.stack, ts: t };
      if (!fields.fatal && (Math.random() >= errorSampleRate || !allowError())) return;
      recentErrors = [...recentErrors, { type: fields.type, message: fields.message.slice(0, 500), ts: t }].slice(-RECENT_ERRORS);
      const event: PulsoEvent = {
        ...base(),
        kind: "error",
        type: fields.type,
        message: fields.message,
        fatal: fields.fatal,
        handled: fields.handled,
        ...(fields.stack ? { stack: fields.stack } : {}),
        ...(fields.tags ? { tags: fields.tags } : {}),
        ...(fields.extra ? { extra: fields.extra } : {}),
        ...(fields.fingerprint ? { fingerprint: fields.fingerprint } : {}),
      };
      const crumbs = breadcrumbs.get();
      if (crumbs.length > 0) event.breadcrumbs = crumbs;
      breadcrumbs.add("error", `${fields.type}: ${fields.message}`);
      emit(event, { urgent: fields.fatal });
    } catch (e) {
      log("could not capture the error", e);
    }
  };

  // ───────── Rendimiento ─────────
  const recordMetric = (name: string, value: number, unit: "ms" | "score" | "bytes" | "count" = "ms", attrs?: Attrs) => {
    if (!analytics || !performanceAllowed || closed || !Number.isFinite(value)) return;
    if (Math.random() >= perfSampleRate) return;
    const safe = safeAttrs(attrs);
    emit({
      ...base(),
      kind: "perf",
      name: clip(name, LIMITS.name),
      value: Math.round(value * 1000) / 1000,
      unit,
      ...(safe ? { attrs: safe } : {}),
    });
  };

  const performanceOn = () => analytics && performanceAllowed && !closed;
  const propagation = options.performance?.tracePropagationTargets;

  /** Context of a parent span or traceparent header, or null when there is none or it is malformed. */
  const parentContext = (parent: SpanParent | undefined): TraceContext | null => {
    if (!parent) return null;
    return parseTraceparent(typeof parent === "string" ? parent : parent.traceparent);
  };

  /** Spans are sampled once per trace (sampleRate), so a trace is either complete or absent. */
  const makeSpan = (name: string, attrs: Attrs | undefined, parent: SpanParent | undefined, record = true): Span => {
    const from = parentContext(parent);
    const context: TraceContext = {
      traceId: from?.traceId ?? hexId(16),
      spanId: hexId(8),
      sampled: from ? from.sampled : Math.random() < perfSampleRate,
    };
    const start = monotonic();
    let ended = false;
    const span: Span = {
      traceId: context.traceId,
      spanId: context.spanId,
      traceparent: formatTraceparent(context),
      child: (childName, childAttrs) => makeSpan(childName, childAttrs, span),
      end(extra, status: SpanStatus = "ok") {
        const duration = monotonic() - start;
        if (ended) return duration;
        ended = true;
        if (record && context.sampled && performanceOn() && Number.isFinite(duration)) {
          const safe = safeAttrs({ ...attrs, ...extra });
          emit({
            ...base(),
            kind: "perf",
            name: clip(name, LIMITS.name),
            value: Math.round(duration * 1000) / 1000,
            unit: "ms",
            ...(safe ? { attrs: safe } : {}),
            traceId: context.traceId,
            spanId: context.spanId,
            ...(from ? { parentSpanId: from.spanId } : {}),
            status,
          });
        }
        return duration;
      },
    };
    return span;
  };
  const startSpan = (name: string, attrs?: Attrs, parent?: SpanParent): Span => makeSpan(name, attrs, parent);

  const startRequest = (method: string, url: string, parent?: SpanParent): RequestSpan => {
    const verb = clip(String(method || "GET").toUpperCase(), 16);
    const span = makeSpan("http.request", { method: verb, ...normalizeUrl(url) }, parent);
    // Only the traceparent header, only to origins the app listed, only with performance consent.
    const headers: Record<string, string> =
      performanceOn() && allowsPropagation(propagation, url) ? { traceparent: span.traceparent } : {};
    return {
      traceId: span.traceId,
      spanId: span.spanId,
      traceparent: span.traceparent,
      child: (name, attrs) => span.child(name, attrs),
      headers,
      end: (status) => {
        const code = Number.isFinite(status) ? Math.trunc(status) : 0;
        return span.end({ status: code }, code === 0 || code >= 500 ? "error" : "ok");
      },
    };
  };

  const vitals = options.performance?.webVitals !== false && platform === "web";
  if (vitals || options.performance?.instrumentFetch) {
    void import("./perf.js")
      .then(({ observeWebVitals, instrumentFetch }) => {
        if (closed) return;
        if (vitals) {
          cleanups.push(observeWebVitals((name, value, unit) => recordMetric(name, value, unit)));
        }
        if (options.performance?.instrumentFetch) {
          cleanups.push(
            instrumentFetch(
              endpoint,
              (info) => {
                if (!analytics || !performanceAllowed) return;
                breadcrumbs.add("http", `${info.method} ${info.host}${info.path} → ${info.status || "network error"}`);
              },
              (method, url) => (performanceOn() ? startRequest(method, url) : undefined),
            ),
          );
        }
      })
      .catch((e) => log("instrumentation unavailable", e));
  }

  // ───────── Feedback ─────────
  const submitFeedback = async (kind: FeedbackKind, payload: FeedbackPayload, extra: Props = {}) => {
    if (closed) throw new PulsoClosedError();
    await ready;
    const feedback = await getFeedback();
    if (closed) throw new PulsoClosedError();
    const body = feedback.build(
      kind,
      payload,
      {
        ...(userId != null ? { userId } : {}),
        ...(anonymousId != null ? { anonymousId } : {}),
        sessionId: sessions.id,
        ...(ctx.appVersion !== undefined ? { appVersion: ctx.appVersion } : {}),
        ...(ctx.platform !== undefined ? { platform: ctx.platform } : {}),
      },
      { ...(options.redact === false ? extra : redact(extra)), ...(device ? { device } : {}), ctx },
    );
    if (options.redact !== false) body.metadata = redact(body.metadata);
    return feedback.submit(body);
  };

  // ───────── Handlers globales ─────────
  let uninstallHandlers: (() => void) | null = null;
  const installHandlers = () => {
    if (options.captureUnhandled !== false && !uninstallHandlers) uninstallHandlers = installGlobalHandlers(client);
  };

  const flush = async (opts: { keepalive?: boolean } = {}) => {
    if (!opts.keepalive) await ready;
    await queue.flush(opts.keepalive);
    if (feedback && feedback.pending() > 0 && !opts.keepalive) await feedback.flush();
    if (surveyStore && !opts.keepalive) {
      await surveyStore.loaded;
      if (surveyStore.pending() > 0) await surveyStore.flush();
    }
  };

  const routeOf = (name: string) => {
    if (options.excludeScreens?.includes(name)) return null;
    try {
      const route = options.normalizeScreen
        ? options.normalizeScreen(name)
        : name.split(/[?#]/)[0]!.replace(/(^|\/)(?:\d+|[a-f\d-]{32,36})(?=\/|$)/gi, "$1[id]");
      return route && !options.excludeScreens?.includes(route) ? route : null;
    } catch {
      return null;
    }
  };
  let lastScreen: string | null = null;
  const sendScreen = (route: string, props?: Props) => {
    const name = clip(route, LIMITS.name);
    lastScreen = name;
    sessions.touch();
    const safe = safeRecord({ ...superProps, ...props });
    emit({ ...base(), kind: "screen", name, ...(safe ? { props: safe } : {}) });
    breadcrumbs.add("navigation", route);
  };
  /** An automatic screen, skipped when it repeats the previous screen name. */
  const autoScreen = (path: string) => {
    if (!analytics || closed) return;
    const route = routeOf(path);
    if (route && clip(route, LIMITS.name) !== lastScreen) sendScreen(route);
  };
  const consentListeners = new Set<(value: ReturnType<PulsoClient["getConsent"]>) => void>();
  const notifyConsent = () => {
    for (const listener of consentListeners) {
      try {
        listener(client.getConsent());
      } catch (e) {
        log("consent listener failed", e);
      }
    }
  };
  let identityRevision = 0;
  const rotateIdentity = () => {
    userId = null;
    history = [];
    breadcrumbs.clear();
    recentErrors = [];
    lastError = null;
    superProps = {};
    if (useAnonymousId) {
      anonymousId = randomId();
      void writer.raw(keys.anon, anonymousId);
    }
    void writer.json(keys.owner, () => userId);
    sessions.rotate();
    flagStore.resetEtag();
    surveyStore?.drop();
    surveyStore?.clearExclusions();
    if (!surveyStore) void writer.remove(keys.surveysDone);
  };
  const client: PulsoClient<F> = {
    enabled: true,
    ...(options.debug
      ? {
          clearInspector: () => {
            history = [];
          },
          inspect: () => ({
            session: sessions.id,
            user: userId,
            ...(ctx.appVersion !== undefined ? { version: ctx.appVersion } : {}),
            ...(typeof superProps.premium === "boolean" ? { premium: superProps.premium } : {}),
            pending: queue.size,
            sent,
            events: history,
            online,
          }),
          simulateFlag: (key: string, value?: FlagValue) => flagStore.simulate(key, value),
        }
      : {}),
    ready,
    getFlag: ((key: string, fallback?: FlagValue) =>
      readFlag(flagStore.get(), defaults, key, fallback)) as PulsoClient<F>["getFlag"],
    isEnabled: (key, fallback) => readEnabled(flagStore.get(), defaults, key, fallback),
    getAssignment: flagStore.assigned,
    getFlags: () => flagStore.get(),
    subscribe: (listener) => flagStore.subscribe(listener),
    refreshFlags: () => flagStore.refresh(),

    identify: async (id, traits) => {
      const next = clipOptional(id, LIMITS.userId) ?? null;
      const revision = ++identityRevision;
      if (userId && next !== userId) {
        await ready;
        if (closed || revision !== identityRevision) return;
        rotateIdentity();
        if (!next) return flagStore.refresh();
      }
      const changed = next !== userId;
      userId = next;
      if (changed) {
        flagStore.resetEtag();
        surveyStore?.drop();
      }
      const safeTraits = safeRecord(traits);
      if (next && (changed || safeTraits)) {
        await ready;
        if (closed || revision !== identityRevision) return;
        void writer.json(keys.owner, () => userId);
        emit({ ...base(), kind: "identify", ...(safeTraits ? { traits: safeTraits } : {}) });
      }
      if (!changed) return;
      return flagStore.refresh();
    },
    reset: async () => {
      const revision = ++identityRevision;
      await ready;
      if (closed || revision !== identityRevision) return;
      rotateIdentity();
      return flagStore.refresh();
    },
    getAnonymousId: () => anonymousId,
    getSessionId: () => sessions.id,
    linkRevenueCat: (appUserId) => {
      const id = clipOptional(appUserId, LIMITS.userId);
      if (!id) return;
      emit({ ...base(), kind: "alias", provider: "revenuecat", externalId: id });
    },

    track: (name, props) => {
      const rate = options.eventSampleRates?.[name];
      if (typeof rate === "number" && Math.random() >= rate) return;
      if (!analytics || closed) return;
      sessions.touch();
      const safe = safeRecord({ ...superProps, ...props });
      const event = clip(name, LIMITS.name);
      emit({ ...base(), kind: "track", name: event, ...(safe ? { props: safe } : {}) });
      breadcrumbs.add("track", name);
      triggerSurveys(event);
    },
    trackCampaign: (campaign) => {
      if (!analytics || closed) return;
      const props = cleanCampaign(campaign);
      if (!props) return;
      sessions.touch();
      // Only the campaign fields: no super properties, URL or referrer.
      emit({ ...base(), kind: "track", name: CAMPAIGN_EVENT, props });
      breadcrumbs.add("track", CAMPAIGN_EVENT);
      triggerSurveys(CAMPAIGN_EVENT);
    },
    screenDuration: (name, ms) => {
      const route = routeOf(name);
      if (route && ms > 0) recordMetric("screen.duration", ms, "ms", { screen: route });
    },
    screen: (name, props) => {
      if (!analytics || closed) return;
      const route = routeOf(name);
      if (route) sendScreen(route, props);
    },
    setSuperProperties: (props) => {
      superProps = { ...superProps, ...props };
    },
    getConsent: () => ({ analytics, crashes: reporting, performance: analytics && performanceAllowed }),
    onConsentChange: (listener) => {
      consentListeners.add(listener);
      return () => {
        consentListeners.delete(listener);
      };
    },
    setConsent: (changes) => {
      if (changes.analytics !== undefined) client.setAnalytics(changes.analytics);
      if (changes.crashes !== undefined) client.setErrorReporting(changes.crashes);
      if (changes.performance !== undefined) {
        performanceAllowed = changes.performance;
        notifyConsent();
      }
      queue.clear((e) => !allowedKind(e));
      history = [];
      breadcrumbs.clear();
    },
    setAnalytics: (enabled) => {
      if (enabled === analytics) return;
      analytics = enabled;
      if (!enabled) {
        queue.clear((e) => e.kind !== "error");
        breadcrumbs.clear();
        history = [];
        surveyStore?.drop();
        surveyStore?.clearOutbox();
      } else if (anonymousId) sessions.rotate();
      notifyConsent();
    },

    captureNativeCrash: (report) => {
      if (!reporting || closed || !Number.isSafeInteger(report.ts) || report.ts <= 0) return;
      const appVersion = clipOptional(report.version, 80);
      const buildNumber = clipOptional(report.build, 80);
      emit(
        {
          kind: "error",
          id: randomId(),
          ts: report.ts,
          type: clip(report.type, 200),
          message: clip(report.message ?? "Native crash", 4000),
          fatal: report.fatal !== false,
          handled: false,
          ctx: {
            platform,
            ...(appVersion !== undefined ? { appVersion } : {}),
            ...(buildNumber !== undefined ? { buildNumber } : {}),
          },
          ...(report.stack != null ? { stack: report.stack.slice(0, 32000) } : {}),
          tags: { source: "native" },
        },
        { urgent: true },
      );
    },
    captureException,
    captureMessage: (message, opts) => captureException({ name: "Message", message }, opts),
    addBreadcrumb: ({ category, message, data }) => breadcrumbs.add(category, message, data),
    setErrorReporting: (enabled) => {
      if (enabled === reporting || closed) return;
      reporting = enabled;
      if (enabled) installHandlers();
      else {
        uninstallHandlers?.();
        uninstallHandlers = null;
        lastError = null;
        history = [];
        queue.clear((e) => e.kind === "error");
        recentErrors = [];
      }
      notifyConsent();
    },
    getRecentErrors: () => [...recentErrors],

    startSpan,
    beginSpan: startSpan,
    startScreenLoad: (screen, parent) => {
      const route = routeOf(screen);
      return makeSpan("screen.load", route ? { screen: clip(route, LIMITS.name) } : undefined, parent, route !== null);
    },
    startRequest,
    measure: async (name, fn, attrs) => {
      const span = startSpan(name, attrs);
      try {
        const result = await fn();
        span.end({ ok: true });
        return result;
      } catch (e) {
        span.end({ ok: false }, "error");
        throw e;
      }
    },
    markAppReady: (opts = {}) => {
      if (appReadyMarked) return;
      appReadyMarked = true;
      const [value, source] =
        opts.startedAt !== undefined
          ? [Date.now() - opts.startedAt, "custom"]
          : platform === "web"
            ? [monotonic(), "navigation"]
            : [Date.now() - initAt, "sdk_init"];
      // A root span, so app.start opens a trace like any other span. Warm starts are not measured yet.
      if (!performanceOn() || !Number.isFinite(value) || Math.random() >= perfSampleRate) return;
      const safe = safeAttrs({ source, type: "cold" });
      emit({
        ...base(),
        kind: "perf",
        name: "app.start",
        value: Math.round(value * 1000) / 1000,
        unit: "ms",
        ...(safe ? { attrs: safe } : {}),
        traceId: hexId(16),
        spanId: hexId(8),
        status: "ok",
      });
    },
    recordMetric,

    sendFeedback: (payload) => submitFeedback(payload.kind ?? "other", payload),
    requestFeature: (payload) => submitFeedback("idea", payload),
    reportBug: (payload) => submitFeedback("bug", payload, { recentErrors: [...recentErrors], breadcrumbs: breadcrumbs.get() }),
    pendingFeedback: () => feedback?.pending() ?? 0,

    surveys: async () => {
      if (!surveysAllowed()) return [];
      try {
        return await (await getSurveys()).list();
      } catch (e) {
        log("could not read surveys", e);
        return [];
      }
    },
    onSurvey: (listener) => {
      const first = surveyListeners.size === 0;
      surveyListeners.add(listener);
      if (first && surveysAllowed()) {
        void getSurveys()
          .then((store) => store.prefetch())
          .catch((e) => log("could not load surveys", e));
      }
      return () => {
        surveyListeners.delete(listener);
      };
    },
    surveyShown: (surveyId) => recordSurvey("shown", surveyId),
    dismissSurvey: (surveyId) => recordSurvey("dismissed", surveyId),
    completeSurvey: (surveyId, answers) => recordSurvey("completed", surveyId, answers ?? {}),
    pendingSurveyResponses: () => surveyStore?.pending() ?? 0,

    flush,
    close: () => {
      if (closed) return;
      closed = true;
      uninstallHandlers?.();
      uninstallHandlers = null;
      for (const c of cleanups)
        try {
          c();
        } catch (e) {
          log("cleanup failed", e);
        }
      queue.close();
      feedback?.close();
      surveyStore?.close();
      surveyListeners.clear();
      consentListeners.clear();
      flagStore.clearListeners();
      transport.close();
    },
  };

  if (reporting) installHandlers();
  const webScreens = autocaptures("screens");
  const webClicks = autocaptures("clicks");
  if ((webScreens || webClicks) && runtimeGlobals().document) {
    void import("./autocapture.js")
      .then(({ clickProps, normalizePath, watchClicks, watchLocation }) => {
        if (closed) return;
        if (webScreens) cleanups.push(watchLocation((path) => autoScreen(normalizePath(path))));
        if (webClicks) {
          const route = () => {
            const path: unknown = runtimeGlobals().location?.pathname;
            return typeof path === "string" ? routeOf(normalizePath(path)) : null;
          };
          cleanups.push(watchClicks((element) => trackAuto("element_clicked", clickProps(element, route()))));
        }
      })
      .catch((e) => log("autocapture unavailable", e));
  }
  for (const setup of options.integrations ?? []) {
    void ready
      .then(async () => {
        if (closed) return;
        const dispose = await setup(client);
        if (dispose) {
          if (closed) dispose();
          else cleanups.push(dispose);
        }
      })
      .catch((e) => log("integration unavailable", e));
  }
  return client;
}
