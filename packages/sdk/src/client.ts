import { createAppLifecycle } from "./app-lifecycle.js";
import { createCore, STORAGE_TIMEOUT_MS } from "./core.js";
import { createDisabledClient, disabledReason, secretPrefix } from "./disabled.js";
import { createErrorCapture } from "./error-capture.js";
import { createFlagStore, type FlagContext, readEnabled, readFlag } from "./flags.js";
import { installGlobalHandlers } from "./handlers.js";
import { createLazyFeedback } from "./lazy-feedback.js";
import { createLazySurveys } from "./lazy-surveys.js";
import { clip, clipOptional, LIMITS, safeRecord } from "./sanitize.js";
import { createTracing } from "./tracing.js";
import { createTracking } from "./tracking.js";
import type { AutocaptureOptions, Flags, FlagValue, PulsoClient, PulsoOptions, RegisteredFlags } from "./types.js";
import { randomId, runtimeGlobals, unref, within } from "./util.js";

const SDK = { name: "pulso-js", version: "0.11.0", language: "typescript", protocol: 1 };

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
  const core = createCore(options, SDK);
  const { state, storage, writer, transport, keys, log, read, ctx, useAnonymousId } = core;
  const { cleanups, breadcrumbs, queue, sessions, allowedKind, emit, base } = core;

  // ───────── Flags ─────────
  const flagContext = (): FlagContext => {
    const c: FlagContext = {};
    if (state.userId) c.userId = state.userId;
    if (state.anonymousId) c.anonymousId = state.anonymousId;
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
    isClosed: () => state.closed,
    log,
  });

  // ───────── Features ─────────
  const autocapture = options.autocapture;
  const autocaptures = (key: keyof AutocaptureOptions) =>
    autocapture === true || (typeof autocapture === "object" && autocapture?.[key] === true);
  const surveys = createLazySurveys(core, () => ready);
  const feedback = createLazyFeedback(core, () => ready);
  const errors = createErrorCapture(core);
  const tracking = createTracking(core, surveys.trigger);
  const tracing = createTracing(core);
  const lifecycle = createAppLifecycle(core, autocaptures("lifecycle"), tracking.trackAuto);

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
    const [cachedFlags, storedSession, anon, owner, storedVersion] = await Promise.all([
      read(keys.flags),
      read(keys.session),
      loadAnonymousId(),
      read(keys.owner),
      lifecycle.enabled ? read(keys.version) : null,
    ]);
    // Earlier Pulso state on the device: without it, a launch with no stored version is a new install.
    const hadState =
      anonymousIdStored === null ? null : anonymousIdStored || cachedFlags !== null || storedSession !== null || owner !== null;
    const switched = typeof owner === "string" && owner !== state.userId;
    // Another person: the surveys the previous one completed or dismissed may be offered again.
    if (switched) void writer.remove(keys.surveysDone);
    state.anonymousId = switched && useAnonymousId ? randomId() : anon;
    if (switched && state.anonymousId) void writer.raw(keys.anon, state.anonymousId);
    void writer.json(keys.owner, () => state.userId);
    flagStore.load(cachedFlags);
    const provisional = sessions.load(switched ? null : storedSession);
    // Events created before loading had no anonymousId and maybe a provisional sessionId.
    queue.patch((e) => ({
      ...e,
      ...(provisional && e.sessionId === provisional ? { sessionId: sessions.id } : {}),
      ...(state.anonymousId && !e.anonymousId ? { anonymousId: state.anonymousId } : {}),
    }));
    await queue.load();
    lifecycle.start(storedVersion, hadState);
    const pendingFeedback = await read(keys.feedback);
    if (!state.closed && Array.isArray(pendingFeedback) && pendingFeedback.length) {
      await within(feedback.load(), STORAGE_TIMEOUT_MS, undefined);
    }
    const pendingSurveys = await read(keys.surveyOutbox);
    // The outbox loads in the background once `ready` resolves, and `flush` waits for it.
    if (!state.closed && state.analytics && Array.isArray(pendingSurveys) && pendingSurveys.length) {
      await within(surveys.load(), STORAGE_TIMEOUT_MS, undefined);
    }
  })().catch((e) => log("could not read the cache", e));

  const network = (connected: boolean) => {
    if (state.closed) return;
    const changed = state.online !== connected;
    state.online = connected;
    queue.setPaused(!state.online);
    if (changed && state.online) {
      void flagStore.refresh();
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
  void flagStore.refresh();
  const interval = options.refreshIntervalMs ?? 5 * 60_000;
  if (interval > 0) {
    const timer = unref(setInterval(() => void flagStore.refresh(), interval));
    cleanups.push(() => clearInterval(timer));
  }

  // ───────── Lifecycle (background and foreground) ─────────
  const onBackground = () => {
    sessions.background();
    void queue.flush(true);
  };
  const onForeground = () => {
    sessions.foreground();
    void flagStore.refresh();
  };
  if (options.appState) {
    const sub = options.appState.addEventListener("change", (next) => {
      if (next === "active") {
        onForeground();
        lifecycle.foreground();
      } else if (next === "background") {
        lifecycle.background();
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

  tracing.instrument();

  // ───────── Global handlers ─────────
  let uninstallHandlers: (() => void) | null = null;
  const installHandlers = () => {
    if (options.captureUnhandled !== false && !uninstallHandlers) uninstallHandlers = installGlobalHandlers(client);
  };

  const flush = async (opts: { keepalive?: boolean } = {}) => {
    if (!opts.keepalive) await ready;
    await queue.flush(opts.keepalive);
    if (opts.keepalive) return;
    await feedback.flush();
    await surveys.flush();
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
    state.userId = null;
    state.history = [];
    breadcrumbs.clear();
    errors.clear();
    state.superProps = {};
    if (useAnonymousId) {
      state.anonymousId = randomId();
      void writer.raw(keys.anon, state.anonymousId);
    }
    void writer.json(keys.owner, () => state.userId);
    sessions.rotate();
    flagStore.resetEtag();
    surveys.drop();
    surveys.clearExclusions();
  };
  const client: PulsoClient<F> = {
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
      if (state.userId && next !== state.userId) {
        await ready;
        if (state.closed || revision !== identityRevision) return;
        rotateIdentity();
        if (!next) return flagStore.refresh();
      }
      const changed = next !== state.userId;
      state.userId = next;
      if (changed) {
        flagStore.resetEtag();
        surveys.drop();
      }
      const safeTraits = safeRecord(traits);
      if (next && (changed || safeTraits)) {
        await ready;
        if (state.closed || revision !== identityRevision) return;
        void writer.json(keys.owner, () => state.userId);
        emit({ ...base(), kind: "identify", ...(safeTraits ? { traits: safeTraits } : {}) });
      }
      if (!changed) return;
      return flagStore.refresh();
    },
    reset: async () => {
      const revision = ++identityRevision;
      await ready;
      if (state.closed || revision !== identityRevision) return;
      rotateIdentity();
      return flagStore.refresh();
    },
    getAnonymousId: () => state.anonymousId,
    getSessionId: () => sessions.id,
    linkRevenueCat: (appUserId) => {
      const id = clipOptional(appUserId, LIMITS.userId);
      if (!id) return;
      emit({ ...base(), kind: "alias", provider: "revenuecat", externalId: id });
    },

    track: tracking.track,
    trackCampaign: tracking.trackCampaign,
    screenDuration: (name, ms) => {
      const route = tracking.routeOf(name);
      if (route && ms > 0) tracing.recordMetric("screen.duration", ms, "ms", { screen: route });
    },
    screen: tracking.screen,
    setSuperProperties: (props) => {
      state.superProps = { ...state.superProps, ...props };
    },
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
      if (changes.analytics !== undefined) client.setAnalytics(changes.analytics);
      if (changes.crashes !== undefined) client.setErrorReporting(changes.crashes);
      if (changes.performance !== undefined) {
        state.performanceAllowed = changes.performance;
        notifyConsent();
      }
      queue.clear((e) => !allowedKind(e));
      state.history = [];
      breadcrumbs.clear();
    },
    setAnalytics: (enabled) => {
      if (enabled === state.analytics) return;
      state.analytics = enabled;
      if (!enabled) {
        queue.clear((e) => e.kind !== "error");
        breadcrumbs.clear();
        state.history = [];
        surveys.drop();
        surveys.clearOutbox();
      } else if (state.anonymousId) sessions.rotate();
      notifyConsent();
    },

    captureNativeCrash: errors.captureNativeCrash,
    captureException: errors.captureException,
    captureMessage: (message, opts) => errors.captureException({ name: "Message", message }, opts),
    addBreadcrumb: ({ category, message, data }) => breadcrumbs.add(category, message, data),
    setErrorReporting: (enabled) => {
      if (enabled === state.reporting || state.closed) return;
      state.reporting = enabled;
      if (enabled) installHandlers();
      else {
        uninstallHandlers?.();
        uninstallHandlers = null;
        errors.clear();
        state.history = [];
        queue.clear((e) => e.kind === "error");
      }
      notifyConsent();
    },
    getRecentErrors: errors.recent,

    startSpan: tracing.startSpan,
    beginSpan: tracing.startSpan,
    startScreenLoad: (screen, parent) => {
      const route = tracking.routeOf(screen);
      return tracing.makeSpan("screen.load", route ? { screen: clip(route, LIMITS.name) } : undefined, parent, route !== null);
    },
    startRequest: tracing.startRequest,
    measure: tracing.measure,
    markAppReady: tracing.markAppReady,
    recordMetric: tracing.recordMetric,

    sendFeedback: (payload) => feedback.submit(payload.kind ?? "other", payload),
    requestFeature: (payload) => feedback.submit("idea", payload),
    reportBug: (payload) => feedback.submit("bug", payload, { recentErrors: errors.recent(), breadcrumbs: breadcrumbs.get() }),
    pendingFeedback: () => feedback.pending(),

    surveys: surveys.list,
    onSurvey: surveys.onSurvey,
    surveyShown: (surveyId) => surveys.record("shown", surveyId),
    dismissSurvey: (surveyId) => surveys.record("dismissed", surveyId),
    completeSurvey: (surveyId, answers) => surveys.record("completed", surveyId, answers ?? {}),
    pendingSurveyResponses: () => surveys.pending(),

    flush,
    close: () => {
      if (state.closed) return;
      state.closed = true;
      uninstallHandlers?.();
      uninstallHandlers = null;
      for (const c of cleanups)
        try {
          c();
        } catch (e) {
          log("cleanup failed", e);
        }
      queue.close();
      feedback.close();
      surveys.close();
      consentListeners.clear();
      flagStore.clearListeners();
      transport.close();
    },
  };

  if (state.reporting) installHandlers();
  const webScreens = autocaptures("screens");
  const webClicks = autocaptures("clicks");
  if ((webScreens || webClicks) && runtimeGlobals().document) {
    void import("./autocapture.js")
      .then(({ clickProps, normalizePath, watchClicks, watchLocation }) => {
        if (state.closed) return;
        if (webScreens) cleanups.push(watchLocation((path) => tracking.autoScreen(normalizePath(path))));
        if (webClicks) {
          const route = () => {
            const path: unknown = runtimeGlobals().location?.pathname;
            return typeof path === "string" ? tracking.routeOf(normalizePath(path)) : null;
          };
          cleanups.push(watchClicks((element) => tracking.trackAuto("element_clicked", clickProps(element, route()))));
        }
      })
      .catch((e) => log("autocapture unavailable", e));
  }
  for (const setup of options.integrations ?? []) {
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
