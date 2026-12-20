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
/** The furthest attempt and the event that opened it, used to break results down by its platform or version. */
export type Attempt<E> = { times: number[]; entry?: E };

/** A step is an event name, or a predicate for steps that also filter on event properties. */
export type Step<E extends FunnelEvent = FunnelEvent> = string | ((e: E) => boolean);

const matcher =
  <E extends FunnelEvent>(step: Step<E> | undefined) =>
  (e: E) =>
    step === undefined ? false : typeof step === "string" ? e.name === step : step(e);

/** Furthest attempt of one user, with its entry event. `events` must be sorted by time, then arrival. */
export const furthestAttempt = <E extends FunnelEvent>(
  events: Iterable<E>,
  steps: readonly Step<E>[],
  windowMs: number,
): Attempt<E> => {
  const matches = steps.map(matcher);
  const first = matches[0] ?? (() => false);
  let best: Attempt<E> = { times: [] };
  let open: Attempt<E>[] = [];
  const settle = (a: Attempt<E>) => {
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
      if (next < steps.length && matches[next]?.(e)) a.times.push(e.ts);
    }
    // A repeated first step starts another attempt. Two attempts opened at the same instant would be identical.
    if (first(e) && !open.some((a) => a.times[0] === e.ts)) open.push({ times: [e.ts], entry: e });
    if (open.some((a) => a.times.length === steps.length)) break;
  }
  for (const a of open) settle(a);
  return best;
};

/** Furthest progress of one user. `events` must be sorted by time, then arrival. */
export const userProgress = <E extends FunnelEvent>(
  events: Iterable<E>,
  steps: readonly Step<E>[],
  windowMs: number,
): UserProgress => {
  const { times } = furthestAttempt(events, steps, windowMs);
  return { reached: times.length, times };
};

/** Progress of an open funnel: one closed attempt per entry step, as `userProgress` over `steps.slice(k)`. */
export type OpenProgress<E extends FunnelEvent = FunnelEvent> = {
  /** Steps covered by any attempt, by index. */
  covered: boolean[];
  /** For each step i > 0, the gap from step i-1 inside the earliest-entry attempt that covers both, or undefined. */
  gaps: (number | undefined)[];
  /** Entry event of the attempt that entered at the earliest step. */
  entry?: E;
};

/**
 * Open funnel: a user may enter at any step k and then has to continue k+1, k+2… in order inside the window, with
 * the same attempt rules as the closed funnel.
 */
export const openProgress = <E extends FunnelEvent>(
  events: E[],
  steps: readonly Step<E>[],
  windowMs: number,
): OpenProgress<E> => {
  const covered = steps.map(() => false);
  const gaps: (number | undefined)[] = steps.map(() => undefined);
  let entry: E | undefined;
  steps.forEach((_, k) => {
    const p = furthestAttempt(events, steps.slice(k), windowMs);
    if (p.times.length === 0) return;
    entry ??= p.entry;
    p.times.forEach((t, j) => {
      const i = k + j;
      covered[i] = true;
      if (j > 0 && gaps[i] === undefined) gaps[i] = t - (p.times[j - 1] as number);
    });
  });
  return entry ? { covered, gaps, entry } : { covered, gaps };
};
