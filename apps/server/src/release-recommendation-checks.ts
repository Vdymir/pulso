// When a release is evaluated.
//
// Looking at the same figures again and again until something looks wrong finds something sooner or later. So a release
// has a fixed number of checks, planned from its start, and the 5% error of the intervals is shared among all of them.
// Between two checks the answer is the one of the last check, however many times anyone asks.
import { DAY } from "./util.ts";

const HOUR = 3_600_000;
export const CHECK_EVERY_MS = 6 * HOUR;
/** Devices send in batches, so a check waits this long for the data of its last minutes. */
export const CHECK_DELAY_MS = HOUR;

export const planOf = (startedAt: number, evaluationDays: number, now: number) => {
  const checks = (evaluationDays * DAY) / CHECK_EVERY_MS;
  const elapsed = Math.max(0, Math.floor((now - CHECK_DELAY_MS - startedAt) / CHECK_EVERY_MS));
  const check = Math.min(checks, elapsed);
  return {
    startedAt,
    /** The one that the answer belongs to, from 1. Zero before the first one. */
    check,
    checks,
    /** Nothing after this moment is read. */
    readUntil: startedAt + check * CHECK_EVERY_MS,
    /** When the next check can be asked for, or null after the last one. */
    nextAt: check < checks ? startedAt + (check + 1) * CHECK_EVERY_MS + CHECK_DELAY_MS : null,
    /** The last check is no longer recent. */
    over: elapsed > checks,
  };
};
export type Plan = ReturnType<typeof planOf>;
