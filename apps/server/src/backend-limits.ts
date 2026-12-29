// How much backends may send. Three buckets in memory, for the server, the app and the credential, checked before the body is
// read: a rejection costs almost nothing and what one backend sends never takes the place of everything else.
import { LOG_LIMITS } from "./backend-log-levels.ts";
import { BACKEND_LIMITS as LIMITS } from "./backend-trace-schemas.ts";

const MINUTE = 60_000;
const [MIN_RATE, MAX_RATE] = [1_000, 10_000_000];
/** Clients come back spread over this long. */
const SPREAD_SECONDS = 5;

export interface BackendConfig {
  /** False with PULSO_TRACES=off. */
  readonly enabled: boolean;
  /** Spans per minute of the whole server (PULSO_TRACE_SPANS_PER_MINUTE). */
  readonly spansPerMinute: number;
  /** Days that spans are kept (PULSO_TRACE_DAYS). */
  readonly days: number;
  /** About how much they may take in the database (PULSO_TRACE_MAX_MB). */
  readonly megabytes: number;
}
export const DEFAULT_BACKEND: BackendConfig = {
  enabled: true,
  spansPerMinute: LIMITS.defaultSpansPerMinute,
  days: LIMITS.defaultDays,
  megabytes: LIMITS.defaultMegabytes,
};

/** What came with OTLP that is not a span. It has its own limits and its own space, so that neither takes the other's. */
export interface LogConfig {
  /** False with PULSO_LOGS=off. */
  readonly enabled: boolean;
  /** Logs per minute of the whole server (PULSO_LOG_RECORDS_PER_MINUTE). */
  readonly logsPerMinute: number;
  /** Days that logs are kept (PULSO_LOG_DAYS). */
  readonly days: number;
  /** About how much they may take in the database (PULSO_LOG_MAX_MB). */
  readonly megabytes: number;
}
export const DEFAULT_LOGS: LogConfig = {
  enabled: true,
  logsPerMinute: LOG_LIMITS.defaultLogsPerMinute,
  days: LOG_LIMITS.defaultDays,
  megabytes: LOG_LIMITS.defaultMegabytes,
};

type Env = Record<string, string | undefined>;
/** Reads the settings of the operator. A typo stops the server with its own message. */
const settings = (env: Env) => ({
  whole: (name: string, min: number, max: number, otherwise: number) => {
    const text = env[name]?.trim();
    if (!text) return otherwise;
    const value = Number(text);
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`${name} must be a whole number from ${min} to ${max}`);
    return value;
  },
  on: (name: string) => {
    const state = env[name]?.trim().toLowerCase() || "on";
    if (!["on", "off"].includes(state)) throw new Error(`${name} must be on or off`);
    return state === "on";
  },
});

export const parseLogConfig = (env: Env): LogConfig => {
  const { whole, on } = settings(env);
  return {
    enabled: on("PULSO_LOGS"),
    logsPerMinute: whole("PULSO_LOG_RECORDS_PER_MINUTE", MIN_RATE, MAX_RATE, DEFAULT_LOGS.logsPerMinute),
    days: whole("PULSO_LOG_DAYS", 1, 90, DEFAULT_LOGS.days),
    megabytes: whole("PULSO_LOG_MAX_MB", 10, 1_000_000, DEFAULT_LOGS.megabytes),
  };
};

export const parseBackendConfig = (env: Env): BackendConfig => {
  const { whole, on } = settings(env);
  return {
    enabled: on("PULSO_TRACES"),
    spansPerMinute: whole("PULSO_TRACE_SPANS_PER_MINUTE", MIN_RATE, MAX_RATE, DEFAULT_BACKEND.spansPerMinute),
    days: whole("PULSO_TRACE_DAYS", 1, 90, DEFAULT_BACKEND.days),
    megabytes: whole("PULSO_TRACE_MAX_MB", 10, 1_000_000, DEFAULT_BACKEND.megabytes),
  };
};

/** An app may use half of what the server takes, and a credential half of that, so that nobody leaves the others without. */
export const shares = (perMinute: number) => ({
  server: perMinute,
  app: Math.floor(perMinute / 2),
  credential: Math.floor(perMinute / 4),
});
export const ratesOf = ({ spansPerMinute }: BackendConfig) => shares(spansPerMinute);

/** The limits of one signal. Each one has its own, so that a noisy one never takes the turn or the places of another. */
export const createBackendLimits = (rates: ReturnType<typeof shares>, now: () => number, random: () => number = Math.random) => {
  const buckets = new Map<string, { tokens: number; at: number }>();
  /** Each bucket holds one minute, so that a queue that waited can go at once. */
  const refill = (key: string, rate: number) => {
    const at = now();
    const bucket = buckets.get(key) ?? { tokens: rate, at };
    // A clock that goes back must not take tokens away.
    bucket.tokens = Math.min(rate, bucket.tokens + (Math.max(0, at - bucket.at) / MINUTE) * rate);
    bucket.at = at;
    buckets.set(key, bucket);
    return bucket;
  };
  const each = (appId: string, credentialId: string) =>
    [
      ["server", rates.server],
      [`app:${appId}`, rates.app],
      [`credential:${credentialId}`, rates.credential],
    ] as const;

  let running = 0;
  const runningOf = new Map<string, number>();

  return {
    rates,
    /** Seconds to wait, or null when it may send now. */
    retryAfter: (appId: string, credentialId: string): number | null => {
      const waits = each(appId, credentialId).map(([key, rate]) => {
        const { tokens } = refill(key, rate);
        return tokens > 0 ? 0 : (-tokens / rate) * 60 + 1;
      });
      const wait = Math.max(...waits);
      return wait === 0 ? null : Math.ceil(wait + random() * SPREAD_SECONDS);
    },
    /** Counts what a request brought. The last one that got in may leave the buckets in debt. */
    charge: (appId: string, credentialId: string, records: number): void => {
      for (const [key, rate] of each(appId, credentialId)) refill(key, rate).tokens -= Math.max(1, records);
    },
    /** Takes a place for a request, or answers null when all are taken. Call what it returns when the request ends. */
    enter: (credentialId: string): (() => void) | null => {
      const own = runningOf.get(credentialId) ?? 0;
      if (running >= LIMITS.requests || own >= LIMITS.requestsPerCredential) return null;
      running++;
      runningOf.set(credentialId, own + 1);
      let left = false;
      return () => {
        if (left) return;
        left = true;
        running--;
        const rest = runningOf.get(credentialId)! - 1;
        if (rest > 0) runningOf.set(credentialId, rest);
        else runningOf.delete(credentialId);
      };
    },
    forget: (credentialId: string) => void buckets.delete(`credential:${credentialId}`),
  };
};
export type BackendLimits = ReturnType<typeof createBackendLimits>;
