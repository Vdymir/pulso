// How fast the files grow and how many days are left, from what they had each day (storage-tables.ts).
import type { DB } from "./db.ts";
import { DAY } from "./util.ts";

const KEPT_DAYS = 90;
/** What the pace is read from. Older days say little of what an app does now. */
const LOOKED_DAYS = 14;
/** With fewer there is nothing to tell a pace from a busy day. */
const MIN_DAYS = 3;
const RECENT_DAYS = 3;

export interface DayOfStorage {
  readonly day: number;
  readonly databaseBytes: number;
  readonly telemetryBytes: number | null;
}
/** Bytes a day, from the slowest to the fastest of two readings: the whole period, and its last days. */
export type Pace = { readonly low: number; readonly high: number };

export const createStorageHistory = (db: DB, now: () => number) => {
  const save = db.prepare("INSERT OR REPLACE INTO storage_days (day, database_bytes, telemetry_bytes) VALUES (?, ?, ?)");
  const prune = db.prepare("DELETE FROM storage_days WHERE day <= ?");
  const read = db.prepare("SELECT * FROM storage_days WHERE day > ? AND day <= ? ORDER BY day");
  const today = () => Math.floor(now() / DAY);
  return {
    /** The last reading of a day is the one that stays. */
    note: (databaseBytes: number, telemetryBytes: number | null) => {
      save.run(today(), databaseBytes, telemetryBytes);
      prune.run(today() - KEPT_DAYS);
    },
    days: (): DayOfStorage[] =>
      (read.all(today() - KEPT_DAYS, today()) as { day: number; database_bytes: number; telemetry_bytes: number | null }[]).map(
        (d) => ({ day: d.day * DAY, databaseBytes: d.database_bytes, telemetryBytes: d.telemetry_bytes }),
      ),
  };
};
export type StorageHistory = ReturnType<typeof createStorageHistory>;

/** Null while there are not enough days. */
export const paceOf = (days: readonly { readonly day: number; readonly bytes: number | null }[], now: number): Pace | null => {
  const known = days.filter(
    (d): d is { day: number; bytes: number } => d.bytes !== null && d.day > now - (LOOKED_DAYS + 1) * DAY,
  );
  const last = known.at(-1);
  if (!last) return null;
  const since = (first: { day: number; bytes: number }) => (last.bytes - first.bytes) / ((last.day - first.day) / DAY);
  if (last.day - known[0]!.day < MIN_DAYS * DAY) return null;
  const recent = known.findLast((d) => last.day - d.day >= RECENT_DAYS * DAY)!;
  const [a, b] = [since(known[0]!), since(recent)];
  return { low: Math.round(Math.min(a, b)), high: Math.round(Math.max(a, b)) };
};
export const addPaces = (a: Pace | null, b: Pace | null): Pace | null =>
  a && b ? { low: a.low + b.low, high: a.high + b.high } : (a ?? b);

/** How many days there is room for. `atMost` is null when at the slowest pace it never fills. */
export type DaysLeft = { readonly atLeast: number; readonly atMost: number | null };
/** Null without a pace, or when nothing grows. */
export const daysLeft = (roomBytes: number, pace: Pace | null): DaysLeft | null => {
  if (!pace || pace.high <= 0) return null;
  const room = Math.max(0, roomBytes);
  return { atLeast: Math.floor(room / pace.high), atMost: pace.low > 0 ? Math.floor(room / pace.low) : null };
};
