/**
 * Funnel progress per user.
 *
 * Definition: a user reaches step k when, inside one attempt, they performed steps 1..k in order and every step
 * happened at most `windowMs` after the attempt's first step. Every occurrence of step 1 opens a new attempt, so
 * attempts may overlap. Each user counts once, at the furthest step any attempt reached ("maximum valid progress").
 * Steps from different attempts are never combined. Events with equal timestamps count in arrival order.
 */
export type FunnelEvent = { name: string; ts: number };
export type UserProgress = {
  /** Number of steps reached (0 when the user never performed step 1). */
  reached: number;
  /** Timestamps of the reached steps in the attempt that went furthest (earliest such attempt). */
  times: number[];
};

type Attempt = { times: number[] };

/** Furthest progress of one user. `events` must be sorted by time, then arrival. */
export const userProgress = (events: Iterable<FunnelEvent>, steps: readonly string[], windowMs: number): UserProgress => {
  let best: Attempt = { times: [] };
  let open: Attempt[] = [];
  const settle = (a: Attempt) => {
    if (a.times.length > best.times.length) best = a;
  };
  for (const e of events) {
    // Close attempts whose window has passed: they can no longer advance.
    open = open.filter((a) => {
      const alive = e.ts - (a.times[0] as number) <= windowMs;
      if (!alive) settle(a);
      return alive;
    });
    for (const a of open) {
      const next = a.times.length;
      if (next < steps.length && e.name === steps[next]) a.times.push(e.ts);
    }
    // A repeated first step starts another attempt. Two attempts opened at the same instant would be identical.
    if (e.name === steps[0] && !open.some((a) => a.times[0] === e.ts)) open.push({ times: [e.ts] });
    if (open.some((a) => a.times.length === steps.length)) break;
  }
  for (const a of open) settle(a);
  return { reached: best.times.length, times: best.times };
};
