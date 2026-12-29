// Whether a share of people changed during an outage, against the same hours of other days.
//
// The unit is one person on one day. Two things make the days before less certain than their size says: the same people
// come back, and no two days are alike. The first is counted by person, as in issue-verification-stats.ts. The second is
// estimated from how much the days differ, and widens both sides. As there are few days to estimate it from, an outage must
// also be beyond every one of them.
import { newcombe, wilson } from "./experiment.ts";
import { type Compared, IMPACT_LIMITS as LIMITS } from "./incident-impact-schemas.ts";
import { round } from "./metrics-base.ts";

/** People as numbers, so that a day of a person is one number too. */
export const createPeople = () => {
  const known = new Map<string, number>();
  return (key: string) => {
    let id = known.get(key);
    if (id === undefined) known.set(key, (id = known.size));
    return id;
  };
};
const DAYS = 32;
export const unitOf = (person: number, day: number) => person * DAYS + day;
export const splitUnit = (unit: number) => ({ person: Math.floor(unit / DAYS), day: unit % DAYS });

/** Who was there each day, and who of them had something happen. Day 0 is the outage. */
export const createUnits = () => {
  const units = new Map<number, boolean>();
  return {
    size: () => units.size,
    has: (person: number, day: number) => units.has(unitOf(person, day)),
    add: (person: number, day: number, affected: boolean) => {
      const key = unitOf(person, day);
      if (affected || !units.has(key)) units.set(key, affected);
    },
    /** Only for who was there. Says whether they were. */
    mark: (person: number, day: number) => {
      const key = unitOf(person, day);
      if (!units.has(key)) return false;
      units.set(key, true);
      return true;
    },
    each: () => units,
    *affected() {
      for (const [key, is] of units) if (is) yield key;
    },
  };
};
export type Units = ReturnType<typeof createUnits>;

export interface Totals {
  /** By day, with the outage first. */
  people: number[];
  affected: number[];
  /** How many days of use are worth as much as an independent one. */
  design: number;
  usualPeople: number;
  shared: number;
}
const sum = (list: readonly number[]) => list.reduce((total, n) => total + n, 0);

/** Counts who was there once, and then any number of things that happened to them. */
export const createTotals = (units: Units) => {
  const people = new Array<number>(DAYS).fill(0);
  const own = new Map<number, number>();
  const here = new Set<number>();
  for (const key of units.each().keys()) {
    const { person, day } = splitUnit(key);
    people[day]!++;
    if (day === 0) here.add(person);
    else own.set(person, (own.get(person) ?? 0) + 1);
  }
  let [squares, shared] = [0, 0];
  for (const [person, days] of own) {
    squares += days * days;
    if (here.has(person)) shared++;
  }
  const usual = sum(people) - people[0]!;
  /** `hits` has who and when, as `Units` keep it, and each one was there. */
  return (hits: Iterable<number>): Totals => {
    const affected = new Array<number>(DAYS).fill(0);
    const mine = new Map<number, number>();
    for (const key of hits) {
      const { person, day } = splitUnit(key);
      affected[day]!++;
      if (day > 0) mine.set(person, (mine.get(person) ?? 0) + 1);
    }
    let [squaredHits, products] = [0, 0];
    for (const [person, n] of mine) {
      squaredHits += n * n;
      products += n * (own.get(person) ?? 0);
    }
    const rate = usual > 0 ? (sum(affected) - affected[0]!) / usual : 0;
    const alone = rate * (1 - rate) * usual;
    const spread = squaredHits - 2 * rate * products + rate * rate * squares;
    const design = alone > 0 && own.size > 1 ? Math.max(1, (spread * own.size) / (own.size - 1) / alone) : 1;
    return { people, affected, design, usualPeople: own.size, shared };
  };
};
export const totalsOf = (units: Units) => createTotals(units)(units.affected());

export interface Options {
  worseWhen: "higher" | "lower";
  /** The critical value, wider when many figures are read together. */
  z: number;
  minChange?: number;
}

export const compare = (x: Totals, { worseWhen, z, minChange = LIMITS.minChange }: Options): Compared => {
  const [people = 0, ...usualBy] = x.people;
  const [affected = 0, ...affectedBy] = x.affected;
  const [usual, hits] = [sum(usualBy), sum(affectedBy)];
  const rate = usual > 0 ? hits / usual : 0;
  const noise = rate * (1 - rate);
  const seen = usualBy.map((n, i) => ({ n, rate: n > 0 ? affectedBy[i]! / n : 0 })).filter((d) => d.n > 0);
  // How much the rate really varies from day to day, beyond what chance does (DerSimonian and Laird).
  const effective = usual - sum(seen.map((d) => d.n ** 2)) / Math.max(usual, 1);
  const between =
    noise > 0 && effective > 0
      ? Math.max(0, (sum(seen.map((d) => (d.n * (d.rate - rate) ** 2) / noise)) - (seen.length - 1)) / effective)
      : 0;
  const bounded = (hit: number, n: number, design: number) => wilson(hit / design, n / design, z);
  const a = usual > 0 ? bounded(hits, usual, x.design + (between * sum(seen.map((d) => d.n ** 2))) / usual) : null;
  const b = people > 0 ? bounded(affected, people, 1 + between * people) : null;
  const shares = ({ rate: share, low, high }: { rate: number; low: number; high: number }) => ({
    share: round(share, 6)!,
    low: round(low, 6)!,
    high: round(high, 6)!,
  });
  const days = seen.filter((d) => d.n >= LIMITS.minDayPeople).map((d) => d.rate);
  const [lowest, highest] = [Math.min(...days), Math.max(...days)];
  const shown = {
    outage: b && { people, affected, ...shares(b) },
    usual: a && {
      people: usual,
      affected: hits,
      ...shares(a),
      days: seen.length,
      lowestDay: round(days.length > 0 ? lowest : Math.min(...seen.map((d) => d.rate)), 6)!,
      highestDay: round(days.length > 0 ? highest : Math.max(...seen.map((d) => d.rate)), 6)!,
    },
  };
  const missing = (reason: Compared["reason"]): Compared => ({ ...shown, difference: null, result: "insufficient", reason });
  if (!a || !b) return missing(usual + people > 0 ? "few_people" : "no_data");
  if (people < LIMITS.minPeople || usual < LIMITS.minUsual) return missing("few_people");
  if (days.length < LIMITS.minDays) return missing("few_days");
  // The most that both sides can vary together, as the same people are in them.
  const correlation = Math.min(1, x.shared / Math.sqrt(x.usualPeople * people));
  const d = newcombe(a, b, correlation);
  const isWorse =
    worseWhen === "higher"
      ? d.low > 0 && d.difference >= minChange && b.rate > highest && affected >= LIMITS.minAffected
      : d.high < 0 && -d.difference >= minChange && b.rate < lowest;
  return {
    ...shown,
    difference: { value: round(d.difference, 6)!, low: round(d.low, 6)!, high: round(d.high, 6)! },
    result: isWorse ? "worse" : "no_clear_change",
    reason: null,
  };
};
