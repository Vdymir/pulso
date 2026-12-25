/** globalThis with runtime APIs (document, ErrorUtils, PerformanceObserver) that each platform may or may not define. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- these APIs differ per runtime and are feature-detected before use
export const runtimeGlobals = (): Record<string, any> => globalThis as Record<string, any>;

/** Keeps a timer from holding a Node.js process open. */
export const unref = <T>(timer: T): T => {
  (timer as { unref?: () => void }).unref?.();
  return timer;
};

export const randomId = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = () =>
    Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, "0");
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-${hex().slice(0, 4)}-${hex()}${hex().slice(0, 4)}`;
};

/** Exponential backoff with jitter (±20%). `attempt` starts at 1. */
export const backoff = (attempt: number, base: number, max: number): number =>
  Math.round(Math.min(base * 2 ** (attempt - 1), max) * (0.8 + Math.random() * 0.4));

/** Resolves with `fallback` if the promise takes longer than `ms` or fails. Never rejects. */
export const within = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = unref(setTimeout(() => resolve(fallback), ms));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
/** UTF-8 bytes; without TextEncoder, the worst case. */
export const byteLength = (text: string): number => (encoder ? encoder.encode(text).length : text.length * 3);

export const now = (): number => Date.now();

/** Monotonic clock in ms (performance.now when it exists). */
export const monotonic = (): number => {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return p?.now ? p.now() : Date.now();
};

export const noop = (): void => undefined;

export const detectPlatform = (): string => {
  const g = globalThis as Record<string, unknown>;
  const nav = g.navigator as { product?: string } | undefined;
  if (nav?.product === "ReactNative") return "react-native";
  if (g.document) return "web";
  if ((g.process as { versions?: { node?: string } } | undefined)?.versions?.node) return "node";
  return "unknown";
};
