import { clip, clipOptional, LIMITS, safeRecord, safeTags, toJsonSafe } from "./sanitize.js";
import type { Breadcrumb, CaptureOptions, Props } from "./types.js";

export interface DescribedError {
  type: string;
  message: string;
  stack?: string;
}

const stringify = (value: unknown): string => {
  try {
    return JSON.stringify(toJsonSafe(value)) ?? String(value);
  } catch {
    return "[unserializable]";
  }
};

/** Nunca lanza: los getters de un error pueden fallar y `name`/`message` pueden no ser strings. */
export const describeError = (error: unknown): DescribedError => {
  try {
    if (typeof error === "object" && error !== null && "message" in error) {
      const e = error as { name?: unknown; message?: unknown; stack?: unknown };
      const type = e.name === undefined || e.name === "" ? "Error" : typeof e.name === "string" ? e.name : stringify(e.name);
      return {
        type: clip(type, LIMITS.type),
        message: clip(typeof e.message === "string" ? e.message || type : stringify(e.message), LIMITS.message),
        ...(typeof e.stack === "string" ? { stack: clip(e.stack, LIMITS.stack) } : {}),
      };
    }
    return { type: "NonError", message: clip(typeof error === "string" ? error : stringify(error), LIMITS.message) };
  } catch {
    return { type: "NonError", message: "[unreadable error]" };
  }
};

export const errorFields = (error: unknown, opts: CaptureOptions) => {
  const d = describeError(error);
  return {
    ...d,
    fatal: opts.fatal ?? false,
    handled: opts.handled ?? true,
    tags: safeTags(opts.tags),
    extra: safeRecord(opts.extra),
    fingerprint: clipOptional(opts.fingerprint, LIMITS.fingerprint),
  };
};

/** Errores de scripts de otro origen sin CORS: el navegador no da ninguna información útil. */
const BUILTIN_IGNORED = [/^Script error\.?$/];

export const isIgnored = (message: string, patterns: (string | RegExp)[]): boolean =>
  [...BUILTIN_IGNORED, ...patterns].some((p) => (typeof p === "string" ? message.includes(p) : p.test(message)));

/** Token bucket: como mucho `perMinute` errores por minuto (los fatales siempre pasan). */
export const createRateLimiter = (perMinute: number, clock: () => number = Date.now) => {
  let tokens = perMinute;
  let last = clock();
  return () => {
    const t = clock();
    tokens = Math.min(perMinute, tokens + ((t - last) / 60_000) * perMinute);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
};

export const createBreadcrumbs = (max: number) => {
  let crumbs: Breadcrumb[] = [];
  return {
    add(category: string, message: string, data?: Props) {
      if (max <= 0) return;
      const crumb: Breadcrumb = { ts: Date.now(), category: clip(category, 40), message: clip(message, LIMITS.breadcrumb) };
      const safe = safeRecord(data, 2000);
      if (safe) crumb.data = safe;
      crumbs = [...crumbs, crumb].slice(-max);
    },
    get: () => [...crumbs],
    clear() {
      crumbs = [];
    },
  };
};
