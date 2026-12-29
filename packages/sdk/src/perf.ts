import type { FetchLike } from "./types.js";
import { monotonic, noop, runtimeGlobals } from "./util.js";

type Report = (name: string, value: number, unit: "ms" | "score") => void;
/** A PerformanceEntry subtype (largest-contentful-paint, layout-shift, event...), read field by field. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- entry shapes vary by type and are missing from some DOM typings
type Entry = Record<string, any>;

/**
 * Web Vitals without dependencies (a close approximation of the `web-vitals` library):
 * FCP and TTFB on load; LCP, CLS and INP when the page is hidden for the first time.
 */
export const observeWebVitals = (report: Report): (() => void) => {
  const g = runtimeGlobals();
  const PO = g.PerformanceObserver;
  const doc = g.document;
  if (!PO || !doc) return noop;
  const supported: readonly string[] = PO.supportedEntryTypes ?? [];
  const observers: { disconnect(): void }[] = [];
  const observe = (type: string, cb: (entry: Entry) => void, extra: Record<string, unknown> = {}) => {
    if (!supported.includes(type)) return;
    try {
      const po = new PO((list: { getEntries(): Entry[] }) => {
        for (const entry of list.getEntries()) cb(entry);
      });
      po.observe({ type, buffered: true, ...extra });
      observers.push(po);
    } catch {
      // type not supported in this browser
    }
  };

  let lcp = 0;
  let cls = 0;
  let windowValue = 0;
  let windowFirst = 0;
  let windowLast = 0;
  let inp = 0;

  observe("paint", (e) => {
    if (e.name === "first-contentful-paint") report("web.fcp", e.startTime, "ms");
  });
  observe("largest-contentful-paint", (e) => {
    lcp = e.startTime;
  });
  observe("layout-shift", (e) => {
    if (e.hadRecentInput) return;
    // Session windows: <1 s between shifts and <5 s in total. CLS is the worst window.
    if (windowValue > 0 && e.startTime - windowLast < 1000 && e.startTime - windowFirst < 5000) {
      windowValue += e.value;
    } else {
      windowValue = e.value;
      windowFirst = e.startTime;
    }
    windowLast = e.startTime;
    cls = Math.max(cls, windowValue);
  });
  observe(
    "event",
    (e) => {
      if (e.interactionId) inp = Math.max(inp, e.duration);
    },
    { durationThreshold: 40 },
  );

  try {
    const nav = g.performance?.getEntriesByType?.("navigation")?.[0];
    if (nav && nav.responseStart > 0) report("web.ttfb", nav.responseStart, "ms");
  } catch {
    // sin Navigation Timing
  }

  let reported = false;
  const onHidden = () => {
    if (reported || doc.visibilityState !== "hidden") return;
    reported = true;
    if (lcp > 0) report("web.lcp", lcp, "ms");
    report("web.cls", Math.round(cls * 1000) / 1000, "score");
    if (inp > 0) report("web.inp", inp, "ms");
  };
  doc.addEventListener("visibilitychange", onHidden, true);
  g.addEventListener?.("pagehide", onHidden, true);

  return () => {
    for (const o of observers) o.disconnect();
    doc.removeEventListener("visibilitychange", onHidden, true);
    g.removeEventListener?.("pagehide", onHidden, true);
  };
};

import { normalizeUrl } from "./url.js";

export interface HttpInfo {
  method: string;
  host: string;
  path: string;
  status: number;
  durationMs: number;
}

/**
 * Lets the caller trace each request: headers to add before it is sent and a callback when it settles. `carries` says that
 * the app already put a `traceparent` in it.
 */
export type RequestTracer = (
  method: string,
  url: string,
  carries: boolean,
) => { headers: Readonly<Record<string, string>>; end: (status: number) => void } | undefined;

const headersOf = (input: Parameters<FetchLike>[0], init: Parameters<FetchLike>[1]) =>
  init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined);

/** Copies the request headers and adds the tracer's, without replacing a header the app already set. */
const withHeaders = (
  input: Parameters<FetchLike>[0],
  init: Parameters<FetchLike>[1],
  extra: Readonly<Record<string, string>>,
) => {
  const H = (globalThis as { Headers?: typeof Headers }).Headers;
  if (!H || Object.keys(extra).length === 0) return init;
  const headers = new H(headersOf(input, init));
  for (const [k, v] of Object.entries(extra)) if (!headers.has(k)) headers.set(k, v);
  return { ...init, headers };
};

/**
 * Wraps global `fetch` to measure the app's requests, skipping those that start with `skipPrefix`.
 * With `trace`, each request also gets the tracer's headers and is reported back when it settles.
 */
export const instrumentFetch = (skipPrefix: string, onRequest: (info: HttpInfo) => void, trace?: RequestTracer): (() => void) => {
  const g = globalThis as { fetch?: FetchLike };
  const original = g.fetch;
  if (!original) return noop;
  const wrapped: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(skipPrefix)) return original(input, init);
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const start = monotonic();
    let traced: ReturnType<RequestTracer>;
    try {
      const H = (globalThis as { Headers?: typeof Headers }).Headers;
      traced = trace?.(method, url, H !== undefined && new H(headersOf(input, init)).has("traceparent"));
      if (traced) init = withHeaders(input, init, traced.headers);
    } catch {
      traced = undefined;
    }
    const done = (status: number) => {
      try {
        traced?.end(status);
        onRequest({ method, ...normalizeUrl(url), status, durationMs: monotonic() - start });
      } catch {
        // measuring never breaks the request
      }
    };
    try {
      const res = await original(input, init);
      done(res.status);
      return res;
    } catch (e) {
      done(0);
      throw e;
    }
  };
  g.fetch = wrapped;
  return () => {
    if (g.fetch === wrapped) g.fetch = original;
  };
};
