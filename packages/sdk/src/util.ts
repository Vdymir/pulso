/** globalThis with runtime APIs (document, ErrorUtils, PerformanceObserver) that each platform may or may not define. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- these APIs differ per runtime and are feature-detected before use
export const runtimeGlobals = (): Record<string, any> => globalThis as Record<string, any>;

/** Que los timers no mantengan vivo un proceso de Node. */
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

/** Backoff exponencial con jitter (±20 %). `attempt` empieza en 1. */
export const backoff = (attempt: number, base: number, max: number): number =>
  Math.round(Math.min(base * 2 ** (attempt - 1), max) * (0.8 + Math.random() * 0.4));

/** Se resuelve con `fallback` si la promesa tarda más de `ms` o falla. Nunca rechaza. */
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
/** Bytes UTF-8; sin TextEncoder, el peor caso. */
export const byteLength = (text: string): number => (encoder ? encoder.encode(text).length : text.length * 3);

export const now = (): number => Date.now();

/** Reloj monotónico en ms (performance.now si existe). */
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
