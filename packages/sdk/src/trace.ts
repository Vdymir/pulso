// W3C Trace Context (https://www.w3.org/TR/trace-context/) helpers shared by spans and request instrumentation.

/** Random lowercase hex, never all zeros. Uses crypto.getRandomValues when available. */
export const hexId = (bytes: 8 | 16): string => {
  const out = new Uint8Array(bytes);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(out);
  else for (let i = 0; i < bytes; i++) out[i] = Math.floor(Math.random() * 256);
  if (out.every((b) => b === 0)) out[bytes - 1] = 1;
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
};

export interface TraceContext {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;

/** `00-<traceId>-<spanId>-<flags>`: the version 00 header understood by OpenTelemetry and most tracing backends. */
export const formatTraceparent = (c: TraceContext) => `00-${c.traceId}-${c.spanId}-${c.sampled ? "01" : "00"}`;

/**
 * Reads a traceparent header. Null for what W3C calls invalid, such as upper case or IDs that are all zeros. A later
 * version may add fields after the flags, and its known part is read as version 00.
 */
export const parseTraceparent = (header: string): TraceContext | null => {
  const [, version, traceId = "", spanId = "", flags = "", more] = TRACEPARENT.exec(header.trim()) ?? [];
  if (!version || version === "ff" || (version === "00" && more !== undefined)) return null;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
  return { traceId, spanId, sampled: (parseInt(flags, 16) & 1) === 1 };
};

const pageUrl = () => (globalThis as { location?: { href?: string } }).location?.href;

/** Origin (`scheme://host[:port]`) of an http(s) URL, resolving relative URLs against the page when there is one. */
export const originOf = (url: string): string | null => {
  try {
    const u = new URL(url, pageUrl());
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
};

/**
 * Trace headers go only to origins the app lists. A string must equal the request origin exactly
 * (`https://api.example.com`); a RegExp is tested against the origin. Relative URLs resolve against the
 * page, and never match outside a browser.
 */
export const allowsPropagation = (targets: readonly (string | RegExp)[] | undefined, url: string): boolean => {
  if (!targets?.length) return false;
  const origin = originOf(url);
  if (!origin) return false;
  return targets.some((t) => {
    if (typeof t === "string") return originOf(t) === origin;
    t.lastIndex = 0;
    return t.test(origin);
  });
};
