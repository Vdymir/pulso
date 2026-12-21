import { isoDay, lastDays } from "./csv.ts";
import { shortDay } from "./format.ts";
import { tr } from "./locale.ts";

/** Pure date arithmetic for "compared with the N days before". The server counts days in UTC, and so does this. */

const DAY = 86_400_000;

/** The N complete days that end yesterday. Today is unfinished, so it never takes part in a change. */
export const completeDays = (days: number, now = Date.now()) => ({ from: isoDay(now - days * DAY), to: isoDay(now - DAY) });

/** "Nov 22 to Dec 21": the days a "last N days" view shows, today included. */
export const periodText = (days: number, compared = false, now = Date.now()) => {
  const range = lastDays(days, now);
  const from = shortDay(range.from);
  const to = shortDay(range.to);
  return compared
    ? tr(
        `${from} to ${to}, compared with the ${days} days before`,
        `Del ${from} al ${to}, comparado con los ${days} días anteriores`,
      )
    : tr(`${from} to ${to}`, `Del ${from} al ${to}`);
};

/** How many days of a daily series to ask for, so that `splitDaily` can compare N complete days with the N before. */
export const daysToCompare = (days: number) => 2 * days + 1;

export interface Split<T> {
  /** The N days before the ones on screen, day by day. Days before the app's first activity are null. */
  before: (T | null)[];
  /** The N complete days that end yesterday, and the N before them: what a change compares. */
  recent: T[];
  earlier: T[];
  /** Whether the earlier days hold enough data for a change to mean something. */
  comparable: boolean;
}

/**
 * Splits `daysToCompare(days)` days of a series, oldest first and ending today. An app that started halfway through
 * the earlier period would show a rise that is only its own beginning, so 90% of those days must be after its first
 * activity. Returns null when the answer does not cover the days asked for.
 */
export const splitDaily = <T>(rows: readonly T[], days: number, active: (row: T) => boolean): Split<T> | null => {
  if (rows.length < daysToCompare(days)) return null;
  const all = rows.slice(-daysToCompare(days));
  const first = all.findIndex(active);
  const started = (row: T, index: number) => (first === -1 || index < first ? null : row);
  return {
    before: all.map(started).slice(1, days + 1),
    recent: all.slice(days, 2 * days),
    earlier: all.slice(0, days),
    comparable: first !== -1 && days - first >= days * 0.9,
  };
};
