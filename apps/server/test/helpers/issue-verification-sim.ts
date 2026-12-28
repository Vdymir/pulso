// Made-up rollouts with a known truth, to see how often a verdict is wrong. No database: rows go straight to the judge.
import type { ErrorRow } from "../../src/issue-verification-errors.ts";
import { readExposure } from "../../src/issue-verification-exposure.ts";
import type { ExposureRow } from "../../src/issue-verification-flow.ts";
import { judgePlatform } from "../../src/issue-verification-platform.ts";
import type { State } from "../../src/issue-verification-schemas.ts";
import { recommendationSettingsSchema } from "../../src/release-recommendation-schemas.ts";
import { DAY } from "../../src/util.ts";

const HOUR = 3_600_000;
const START = 20_000 * DAY;
const settings = recommendationSettingsSchema.parse({});
const NONE = {
  app_version: null,
  build_number: null,
  runtime_version: null,
  update_id: null,
  release_id: null,
  deployment_id: null,
};

export const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

export interface Truth {
  people: number;
  /** Errors per day of use before the fix. */
  rate: number;
  /** The part of them that is left with it. */
  left: number;
  /** 0 when everybody has the same rate. With 1, some people have it often and most of them never. */
  uneven: number;
}

/** The states that somebody would see who looks once a day during the whole evaluation. */
export const watch = ({ people, rate, left, uneven }: Truth, next: () => number): State[] => {
  const rows: (ExposureRow & { withFix: boolean })[] = [];
  const errors: ErrorRow[] = [];
  for (let i = 0; i < people; i++) {
    const [often, updated] = [0.1 + 0.8 * next(), next() * 4];
    const own = Math.min(1, uneven === 0 ? rate : next() < 0.1 ? rate * (1 + 9 * uneven) : rate * (1 - uneven));
    for (let day = -14; day < 14; day++) {
      if (next() > often) continue;
      const ts = START + (day + next()) * DAY;
      if (day >= 0 && day < updated) continue;
      const withFix = day >= 0;
      rows.push({ ...NONE, user_key: `u${i}`, ts, withFix });
      if (next() < own * (withFix ? left : 1))
        errors.push({ ...NONE, user: `u${i}`, device: null, ts, last: ts, n: 1, side: withFix ? "withFix" : "before" });
    }
  }
  rows.sort((a, b) => a.ts - b.ts);
  const firstSeen = rows.find((x) => x.withFix)?.ts ?? START;
  return Array.from({ length: 14 }, (_, day) => {
    const now = START + (day + 1) * DAY + HOUR;
    const known = errors.filter((x) => x.ts <= now);
    const exposure = readExposure(
      rows.filter((x) => x.ts <= now),
      known,
      {
        sideOf: (x) => ((x as (typeof rows)[number]).withFix ? "withFix" : "before"),
        ...{ firstSeen, minUsers: settings.minUsers, evaluationDays: settings.evaluationDays, now, general: false },
      },
    );
    const after = known.filter((x) => x.side === "withFix");
    return judgePlatform({
      ...{ basis: "commit", firstSeen, from: START - 14 * DAY, expired: false, exposure, isFlow: true },
      errorsWithFix: { total: after.length, after: (at) => after.find((x) => x.ts > at)?.ts ?? null },
      ...{ unknownErrorAt: null, successorAt: null, incidents: [], settings, family: 1, now },
    }).state;
  });
};
