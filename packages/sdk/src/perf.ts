import { monotonic, noop } from "./util.js";

type Report = (name: string, value: number, unit: "ms" | "score") => void;

/**
 * Web Vitals sin dependencias (aproximación fiel a la librería `web-vitals`):
 * FCP y TTFB al cargar; LCP, CLS e INP al ocultar la página por primera vez.
 */
export const observeWebVitals = (report: Report): (() => void) => {
  const g = globalThis as Record<string, any>;
  const PO = g.PerformanceObserver;
  const doc = g.document;
  if (!PO || !doc) return noop;
  const supported: readonly string[] = PO.supportedEntryTypes ?? [];
  const observers: { disconnect(): void }[] = [];
  const observe = (type: string, cb: (entry: any) => void, extra: Record<string, unknown> = {}) => {
    if (!supported.includes(type)) return;
    try {
      const po = new PO((list: any) => {
        for (const entry of list.getEntries()) cb(entry);
      });
      po.observe({ type, buffered: true, ...extra });
      observers.push(po);
    } catch {
      // tipo no soportado en este navegador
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
    // Ventanas de sesión: <1 s entre cambios y <5 s en total; CLS es la peor ventana.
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

const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;

/** Quita la query y sustituye ids por `:id` para agrupar rutas (`/users/123` → `/users/:id`). */
export const normalizeUrl = (raw: string): { host: string; path: string } => {
  try {
    const u = new URL(raw, "http://relative.invalid");
    const path = u.pathname
      .split("/")
      .map((s) => (ID_SEGMENT.test(s) ? ":id" : s))
      .join("/");
    return { host: u.host === "relative.invalid" ? "" : u.host, path: path.slice(0, 200) };
  } catch {
    return { host: "", path: "[invalid]" };
  }
};

export interface HttpInfo {
  method: string;
  host: string;
  path: string;
  status: number;
  durationMs: number;
}

/** Envuelve `fetch` global para medir las llamadas de la app; ignora las que van a `skipPrefix`. */
export const instrumentFetch = (skipPrefix: string, onRequest: (info: HttpInfo) => void): (() => void) => {
  const g = globalThis as { fetch?: typeof fetch };
  const original = g.fetch;
  if (!original) return noop;
  const wrapped: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (url.startsWith(skipPrefix)) return original(input, init);
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const start = monotonic();
    const done = (status: number) => {
      try {
        onRequest({ method, ...normalizeUrl(url), status, durationMs: monotonic() - start });
      } catch {
        // la medición nunca rompe la petición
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
