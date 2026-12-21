// Ingest limits: how many events per minute one app may send.
//
// Public keys travel inside apps, so anyone can copy one and fill the disk, and a bug can make an app send in a
// loop. Each app has a token bucket in memory, checked before the body is read so that a rejection costs almost
// nothing. Clients keep what a 429 rejects and send it later, so a burst is delayed, not lost, as long as it
// fits in their offline queue.
import { z } from "zod";
import type { DB } from "./db.ts";
import { nowMillis } from "./util.ts";

const MINUTE = 60_000;
export const MIN_LIMIT = 60;
export const MAX_LIMIT = 10_000_000;
/** Largest batch the protocol allows: a client is asked back when a whole one fits. */
const BATCH = 200;
/** Clients come back spread over this long, instead of all in the same second. */
const SPREAD_SECONDS = 30;
export const MAX_RETRY_SECONDS = 3600;

/** null follows the server's default, 0 means no limit. */
export const ingestLimitSchema = z.object({
  eventsPerMinute: z.union([z.literal(0), z.int().min(MIN_LIMIT).max(MAX_LIMIT)]).nullable(),
});

/** PULSO_INGEST_LIMIT: events per minute for apps without their own limit, or null for no limit. */
export const parseIngestLimit = (text: string | undefined): number | null => {
  const value = text?.trim();
  if (!value) return null;
  const limit = Number(value);
  if (limit === 0) return null;
  if (!Number.isInteger(limit) || limit < MIN_LIMIT || limit > MAX_LIMIT) {
    throw new Error(`PULSO_INGEST_LIMIT must be 0 or a whole number from ${MIN_LIMIT} to ${MAX_LIMIT}`);
  }
  return limit;
};

/** Events an app may send at once after being quiet: phones coming back online deliver their queues together. */
const burstOf = (limit: number) => Math.max(limit * 10, 1000);

type Row = { events_per_minute: number | null; throttled: number; last_throttled_at: number | null };

export const createIngestLimits = (
  db: DB,
  {
    serverDefault = null,
    now = nowMillis,
    random = Math.random,
  }: { serverDefault?: number | null; now?: () => number; random?: () => number } = {},
) => {
  const select = db.prepare("SELECT events_per_minute, throttled, last_throttled_at FROM ingest_limits WHERE app_id = ?");
  const save = db.prepare(
    `INSERT INTO ingest_limits (app_id, events_per_minute) VALUES (?, ?)
     ON CONFLICT (app_id) DO UPDATE SET events_per_minute = excluded.events_per_minute`,
  );
  const record = db.prepare(
    `INSERT INTO ingest_limits (app_id, throttled, last_throttled_at) VALUES (?, ?, ?)
     ON CONFLICT (app_id) DO UPDATE SET throttled = throttled + excluded.throttled, last_throttled_at = excluded.last_throttled_at`,
  );
  const buckets = new Map<string, { tokens: number; at: number }>();
  /** Rejections not written yet: writing each one would make a flood expensive again. */
  const pending = new Map<string, { count: number; at: number; savedAt: number }>();

  const limitOf = (appId: string): number | null => {
    const own = (select.get(appId) as Row | undefined)?.events_per_minute ?? null;
    return own === null ? serverDefault : own || null;
  };

  const refill = (appId: string, limit: number) => {
    const at = now();
    const burst = burstOf(limit);
    const bucket = buckets.get(appId) ?? { tokens: burst, at };
    // A clock that goes back must not take tokens away.
    bucket.tokens = Math.min(burst, bucket.tokens + (Math.max(0, at - bucket.at) / MINUTE) * limit);
    bucket.at = at;
    buckets.set(appId, bucket);
    return bucket;
  };

  const flush = (appId: string) => {
    const p = pending.get(appId);
    if (!p || p.count === 0) return;
    record.run(appId, p.count, p.at);
    p.count = 0;
    p.savedAt = now();
  };

  return {
    /** Seconds the client must wait before it sends again, or null when it may send now. */
    retryAfter(appId: string): number | null {
      const limit = limitOf(appId);
      if (limit === null) return null;
      const { tokens } = refill(appId, limit);
      if (tokens > 0) return null;
      const p = pending.get(appId) ?? { count: 0, at: 0, savedAt: Number.NEGATIVE_INFINITY };
      p.count++;
      p.at = now();
      pending.set(appId, p);
      if (p.at - p.savedAt >= MINUTE) flush(appId);
      const seconds = ((Math.min(BATCH, limit) - tokens) / limit) * 60;
      return Math.min(MAX_RETRY_SECONDS, Math.max(1, Math.ceil(seconds + random() * SPREAD_SECONDS)));
    },

    /** Counts what a request brought. The last one allowed may leave the bucket in debt. */
    charge(appId: string, events: number): void {
      const limit = limitOf(appId);
      if (limit !== null) refill(appId, limit).tokens -= Math.max(1, events);
    },

    settings(appId: string) {
      flush(appId);
      const row = select.get(appId) as Row | undefined;
      const limit = limitOf(appId);
      return {
        eventsPerMinute: row?.events_per_minute ?? null,
        serverDefault,
        effective: limit,
        burst: limit === null ? null : burstOf(limit),
        throttled: Number(row?.throttled ?? 0),
        lastThrottledAt: row?.last_throttled_at ?? null,
      };
    },

    save(appId: string, eventsPerMinute: number | null): void {
      save.run(appId, eventsPerMinute);
      // The new limit applies from a full bucket.
      buckets.delete(appId);
    },
  };
};

export type IngestLimits = ReturnType<typeof createIngestLimits>;
