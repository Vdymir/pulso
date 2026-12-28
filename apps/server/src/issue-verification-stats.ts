// How often an issue happens among the people who could have it, before and after a fix.
//
// The unit is a day of use: one person on one UTC day. People would hide that somebody used one version for two weeks and
// the other for an hour, and sessions would leave out the reports that have none. The days of one person are not
// independent, so the variance is counted by person and the intervals use as many days as they are really worth.
import { newcombe, wilson } from "./experiment.ts";
import type { Bounded } from "./release-comparison-stats.ts";

export interface Sample {
  people: number;
  days: number;
  errorDays: number;
  /** How many days are worth as much as an independent one. */
  design: number;
}

/** Adds up days of use, and describes them with a list of whose days had the error. */
export const createTally = () => {
  const people = new Map<string, number>();
  let [days, squares] = [0, 0];
  return {
    day: (person: string) => {
      const own = people.get(person) ?? 0;
      days++;
      squares += 2 * own + 1;
      people.set(person, own + 1);
    },
    has: (person: string) => people.has(person),
    people: () => people.size,
    /** `errors` has the person of each day of use with the error. One that is not known here is somebody else. */
    sample: (errors: readonly string[]): Sample => {
      const own = new Map<string, number>();
      for (const person of errors) own.set(person, (own.get(person) ?? 0) + 1);
      let [squaredErrors, products] = [0, 0];
      for (const [person, n] of own) {
        squaredErrors += n * n;
        products += n * (people.get(person) ?? 0);
      }
      const rate = days > 0 ? Math.min(errors.length / days, 1) : 0;
      const alone = rate * (1 - rate) * days;
      const spread = squaredErrors - 2 * rate * products + rate * rate * squares;
      const design = alone > 0 && people.size > 1 ? Math.max(1, (spread * people.size) / (people.size - 1) / alone) : 1;
      return { people: people.size, days, errorDays: errors.length, design };
    },
  };
};
export type Tally = ReturnType<typeof createTally>;

export const rateOf = (x: Sample, z: number, design = x.design): Bounded | null =>
  x.days > 0 ? wilson(Math.min(x.errorDays, x.days) / design, x.days / design, z) : null;

/** The difference between two samples, wider when the same people are in both (as in release-recommendation-evidence.ts). */
export const differenceOf = (from: Sample, to: Sample, shared: number, z: number) => {
  const [a, b] = [rateOf(from, z), rateOf(to, z, Math.max(from.design, to.design))];
  if (!a || !b) return null;
  const correlation = Math.min(shared, from.people, to.people) / Math.sqrt(from.people * to.people);
  return newcombe(a, b, correlation);
};
export const isLower = (from: Sample, to: Sample, shared: number, z: number) =>
  (differenceOf(from, to, shared, z)?.high ?? 0) < 0;

/**
 * Whether the absence of errors would mean something: with this many days and none of them, chance could not explain it at
 * the earlier rate. Every conclusion needs it, also the bad ones.
 */
export const isEnough = (before: Sample, after: Sample, shared: number, z: number) =>
  after.days > 0 && isLower(before, { ...after, errorDays: 0, design: 1 }, shared, z);

const MOST_DAYS = 1e9;
/** The fewest days of use without errors that would be enough, or null when no number is. */
export const neededDays = (before: Sample, after: Sample, shared: number, z: number) => {
  if (before.errorDays === 0) return null;
  const isOne = (days: number) => isEnough(before, { ...after, people: Math.max(after.people, 1), days }, shared, z);
  if (!isOne(MOST_DAYS)) return null;
  let [low, high] = [0, MOST_DAYS];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (isOne(middle)) high = middle;
    else low = middle;
  }
  return high;
};

/** With at least this part of the errors that were expected, the fix did not do much. */
export const STILL = 0.5;
export type Outcome = "none" | "lower" | "same" | "unclear" | "little";
/** What two samples say. `none`: no errors where there should be some. `little`: not even that would mean anything. */
export const outcomeOf = (before: Sample, after: Sample, shared: number, z: number): Outcome => {
  if (!isEnough(before, after, shared, z)) return "little";
  if (after.errorDays === 0) return "none";
  if (isLower(before, after, shared, z)) return "lower";
  return after.errorDays / after.days >= (before.errorDays / before.days) * STILL ? "same" : "unclear";
};
