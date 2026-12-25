import { DateTime } from "effect";
import type { DB } from "./db.ts";
import { DAY, nowMillis } from "./util.ts";

/** What every dashboard metric shares: rows, UTC day ranges, rounding and short query helpers. */

/** A SQLite result row. Columns are read by name and checked by the queries that select them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- node:sqlite returns untyped rows
export type Row = Record<string, any>;
export type Range = { from: number; to: number; days: number };

export const rangeOf = (days: number, now = nowMillis()): Range => {
  const d = Math.min(Math.max(Math.round(days) || 30, 1), 365);
  const today = Math.floor(now / DAY) * DAY;
  return { from: today - (d - 1) * DAY, to: now, days: d };
};

export const isoDay = (dayNumber: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(dayNumber * DAY));

/** Fills the days without data with empty rows. */
export const fillDays = <E extends Row>(range: Range, rows: Row[], empty: () => E): (E & { day: string })[] => {
  const byDay = new Map(rows.map((r) => [Number(r.day), r]));
  const out: (E & { day: string })[] = [];
  for (let d = range.from / DAY; d <= Math.floor(range.to / DAY); d++) {
    const { day: _d, ...rest } = byDay.get(d) ?? empty();
    out.push({ ...(rest as E), day: isoDay(d) });
  }
  return out;
};

export const round = (n: number | null, digits = 2) => (n === null || !Number.isFinite(n) ? null : Number(n.toFixed(digits)));
export const ratio = (part: number, total: number) => (total > 0 ? round(part / total, 4) : null);

export const reader = (db: DB) => ({
  all: (sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as Row[],
  get: (sql: string, ...params: (string | number | null)[]) => (db.prepare(sql).get(...params) ?? {}) as Row,
});
