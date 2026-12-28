// Who could have the error on one platform, and who had it: before the fix, with it, and without it in the same days.
//
// Each record goes where the code that it ran says, whenever it arrives. The time only tells the days before the fix
// from the days with it, for the code that does not have it.
import type { ErrorRow, Side } from "./issue-verification-errors.ts";
import type { ExposureRow } from "./issue-verification-flow.ts";
import { createTally, type Sample, type Tally } from "./issue-verification-stats.ts";
import { type Plan, planOf } from "./release-recommendation-checks.ts";
import { DAY } from "./util.ts";

const HOUR = 3_600_000;
type Day = { person: string; at: number };
/** The error can come just after midnight, on a flow that was reached just before. */
const daysOf = (x: { user: string; ts: number }) =>
  [...new Set([Math.floor(x.ts / DAY), Math.floor((x.ts - HOUR) / DAY)])].map((day) => `${day} ${x.user}`);

const nobody = (device: string | null, day: number) => `\u0000${day} ${device}`;
export const isSomebody = (person: string) => !person.startsWith("\u0000");

export interface Exposure {
  plan: Plan | null;
  before: Tally;
  meanwhile: Tally;
  /** The days of use with the fix, from the first one, up to the last check. */
  withFix: Day[];
  /** The errors of each side that came on one of its days of use, and the others. */
  linked: Record<Side, Day[]>;
  apart: Record<Side, Day[]>;
  /** Part of the days of use since the fix that do not say what they ran. */
  unknown: number;
}

export const readExposure = (
  rows: Iterable<ExposureRow>,
  errors: readonly ErrorRow[],
  {
    sideOf,
    firstSeen,
    minUsers,
    evaluationDays,
    now,
    general,
  }: {
    sideOf: (x: ExposureRow) => Side | "later" | "unknown";
    firstSeen: number;
    minUsers: number;
    evaluationDays: number;
    now: number;
    /** Without a flow, every error counts, whoever had it. */
    general: boolean;
  },
): Exposure => {
  const sides: Record<Side, { tally: Tally; days: Day[]; last: Map<string, number>; waiting: Map<string, ErrorRow[]> }> = {
    before: { tally: createTally(), days: [], last: new Map(), waiting: new Map() },
    withFix: { tally: createTally(), days: [], last: new Map(), waiting: new Map() },
    meanwhile: { tally: createTally(), days: [], last: new Map(), waiting: new Map() },
  };
  for (const error of errors) {
    if (error.user === null || error.side === null) continue;
    const { waiting } = sides[error.side];
    for (const key of daysOf({ user: error.user, ts: error.ts })) waiting.set(key, [...(waiting.get(key) ?? []), error]);
  }
  const reached = new Set<ErrorRow>();
  let plan: Plan | null = null;
  let [since, unknown] = [0, 0];
  for (const row of rows) {
    if (plan && row.ts > plan.readUntil) break;
    const side = sideOf(row);
    const day = Math.floor(row.ts / DAY);
    if (row.ts >= firstSeen) {
      since++;
      if (side === "unknown") unknown++;
    }
    if (side === "later" || side === "unknown") continue;
    const own = sides[side];
    if (own.last.get(row.user_key) === day) continue;
    own.last.set(row.user_key, day);
    own.tally.day(row.user_key);
    if (side === "withFix") own.days.push({ person: row.user_key, at: row.ts });
    for (const error of own.waiting.get(`${day} ${row.user_key}`) ?? []) reached.add(error);
    // The checks begin when there are enough people for any of them to conclude something. That depends on how many use
    // the fix and never on their errors, so a slow rollout does not use up the checks.
    if (side === "withFix" && !plan && own.tally.people() >= minUsers)
      plan = planOf(Math.max(row.ts, firstSeen), evaluationDays, now);
  }
  const linked: Exposure["linked"] = { before: [], withFix: [], meanwhile: [] };
  const apart: Exposure["apart"] = { before: [], withFix: [], meanwhile: [] };
  const counted = new Set<string>();
  for (const error of errors) {
    if (error.side === null || (plan && error.side === "meanwhile" && error.ts > plan.readUntil)) continue;
    const day = Math.floor(error.ts / DAY);
    // Reports of the same day and kind of device without a person may be the same one again and again, so they are one.
    const person = error.user ?? nobody(error.device, day);
    // Two versions on the same day are still one day of that person.
    const key = `${error.side} ${day} ${person}`;
    if (counted.has(key)) continue;
    counted.add(key);
    (general || reached.has(error) ? linked : apart)[error.side].push({ person, at: error.ts });
  }
  return {
    plan,
    before: sides.before.tally,
    meanwhile: sides.meanwhile.tally,
    withFix: sides.withFix.days,
    linked,
    apart,
    unknown: since > 0 ? unknown / since : 0,
  };
};

const until = (days: readonly Day[], at: number) => days.filter((x) => x.at <= at).map((x) => x.person);

/** What the people with the fix had done at the end of each check, in order. */
export const eachCheck = function* (x: Exposure, ends: readonly number[]) {
  const tally = createTally();
  const seen = new Set<string>();
  let [next, shared] = [0, 0];
  for (const end of ends) {
    for (; next < x.withFix.length && x.withFix[next]!.at <= end; next++) {
      const { person } = x.withFix[next]!;
      tally.day(person);
      if (seen.has(person)) continue;
      seen.add(person);
      if (x.before.has(person)) shared++;
    }
    const [linked, apart] = [until(x.linked.withFix, end), until(x.apart.withFix, end)];
    yield { end, shared, sample: tally.sample(linked), apart: tally.sample(apart), errors: linked.length + apart.length };
  }
};
export type Checked = { end: number; shared: number; sample: Sample; apart: Sample; errors: number };
