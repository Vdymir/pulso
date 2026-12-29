// Performance: metrics, spans, traced requests, app start and the automatic web instrumentation.
import type { ClientCore } from "./core.js";
import { clip, LIMITS, safeAttrs } from "./sanitize.js";
import { allowsPropagation, formatTraceparent, hexId, parseTraceparent, type TraceContext } from "./trace.js";
import type { Attrs, Flags, PulsoClient, RequestSpan, Span, SpanParent, SpanStatus } from "./types.js";
import { normalizeUrl } from "./url.js";
import { monotonic } from "./util.js";

/** A longer start is a process that waited in the background, not a slow app. */
const MAX_APP_START_MS = 180_000;

export const createTracing = (core: ClientCore) => {
  const { options, state, platform, endpoint, breadcrumbs, cleanups, initAt, emit, base, log } = core;
  const perfSampleRate = options.performance?.sampleRate ?? 1;
  let appReadyMarked = false;

  const recordMetric = (name: string, value: number, unit: "ms" | "score" | "bytes" | "count" = "ms", attrs?: Attrs) => {
    if (!state.analytics || !state.performanceAllowed || state.closed || !Number.isFinite(value)) return;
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

  const performanceOn = () => state.analytics && state.performanceAllowed && !state.closed;
  const propagation = options.performance?.tracePropagationTargets;

  /** Context of a parent span or traceparent header, or null when there is none or it is malformed. */
  const parentContext = (parent: SpanParent | undefined): TraceContext | null => {
    if (!parent) return null;
    return parseTraceparent(typeof parent === "string" ? parent : parent.traceparent);
  };

  /** Spans are sampled once per trace (sampleRate), so a trace is either complete or absent. */
  const makeSpan = (
    name: string,
    attrs: Attrs | undefined,
    parent: SpanParent | undefined,
    record = true,
    propagated?: boolean,
  ): Span => {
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
            ...(propagated === undefined ? {} : { propagated }),
          });
        }
        return duration;
      },
    };
    return span;
  };
  const startSpan = (name: string, attrs?: Attrs, parent?: SpanParent): Span => makeSpan(name, attrs, parent);

  /** `carries`: the app already put its own `traceparent` in the request, which stays. */
  const traceRequest = (method: string, url: string, parent?: SpanParent, carries = false): RequestSpan => {
    const verb = clip(String(method || "GET").toUpperCase(), 16);
    // Only the traceparent header, only to origins the app listed, only with performance consent.
    const allowed = !carries && performanceOn() && allowsPropagation(propagation, url);
    const span = makeSpan(
      "http.request",
      { method: verb, ...normalizeUrl(url) },
      parent,
      true,
      propagation?.length ? allowed : undefined,
    );
    const headers: Record<string, string> = allowed ? { traceparent: span.traceparent } : {};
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

  const startRequest = (method: string, url: string, parent?: SpanParent) => traceRequest(method, url, parent);

  /** Web Vitals and `fetch` timing, loaded only when the app uses them. */
  const instrument = () => {
    const vitals = options.performance?.webVitals !== false && platform === "web";
    if (vitals || options.performance?.instrumentFetch) {
      void import("./perf.js")
        .then(({ observeWebVitals, instrumentFetch }) => {
          if (state.closed) return;
          if (vitals) {
            cleanups.push(observeWebVitals((name, value, unit) => recordMetric(name, value, unit)));
          }
          if (options.performance?.instrumentFetch) {
            cleanups.push(
              instrumentFetch(
                endpoint,
                (info) => {
                  if (!state.analytics || !state.performanceAllowed) return;
                  breadcrumbs.add("http", `${info.method} ${info.host}${info.path} → ${info.status || "network error"}`);
                },
                (method, url, carries) => (performanceOn() ? traceRequest(method, url, undefined, carries) : undefined),
              ),
            );
          }
        })
        .catch((e) => log("instrumentation unavailable", e));
    }
  };

  /** How long the app took to start and what that counts from, or null when it was not a real start. */
  const appStart = (startedAt?: number) => {
    if (startedAt !== undefined) return { value: Date.now() - startedAt, source: "custom" };
    if (platform === "web") return { value: monotonic(), source: "navigation" };
    const { launch } = options;
    if (launch?.background) return null;
    const sinceInit = Date.now() - initAt;
    const age = launch?.processAgeMs;
    const known = typeof age === "number" && age >= 0;
    const value = known ? age + sinceInit : sinceInit;
    if (value > MAX_APP_START_MS) return null;
    return known ? { value, source: "process", beforeSdkMs: Math.round(age * 1000) / 1000 } : { value, source: "sdk_init" };
  };

  const methods: Pick<PulsoClient<Flags>, "measure" | "markAppReady"> = {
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
      const start = appStart(opts.startedAt);
      // A root span, so app.start opens a trace like any other span. Warm starts are not measured yet.
      if (!start || !performanceOn() || !Number.isFinite(start.value) || Math.random() >= perfSampleRate) return;
      const { value, ...attrs } = start;
      const safe = safeAttrs({ ...attrs, type: "cold" });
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
  };

  return { ...methods, recordMetric, makeSpan, startSpan, startRequest, instrument };
};
