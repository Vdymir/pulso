// One time measurement compared across app versions: did a release, or an over-the-air update of it, make the app slower?
//
// Percentiles come from every measurement. The verdict compares users, not measurements, because the ones of one user
// are not independent: a user is slow when their median is above the baseline's p75, so the baseline sits near (not
// exactly at) 25%, as in the latency guardrail of experiments. A release is judged when the 95% Newcombe interval of
// the difference in slow users leaves zero out and the p75 moved enough to matter.
//
// A release rolls out to some users first, so this shows what changed with it, not what it caused.
import type { DB } from "./db.ts";
import { newcombe, wilson } from "./experiment.ts";
import { type Range, reader, round, type Row } from "./metrics-base.ts";
import { compareVersions, percentile } from "./util.ts";

/** Fewest users on both sides of a comparison before a release is judged. */
export const MIN_USERS = 30;
/** Smallest change of the p75 that counts, as a fraction of the baseline's. */
export const MIN_CHANGE = 0.05;
const MAX_RELEASES = 12;
const MAX_UPDATES = 12;
/** The newest measurements of the period that are read, so a busy app does not fill the memory. */
const MAX_ROWS = 200_000;
const UNKNOWN = "unknown";

export const DEFAULT_METRIC = "app.start";

type Verdict = "regressed" | "improved" | "stable" | "insufficient" | "incomparable" | "baseline";

export interface Comparison {
  /** The version or update it was compared with. */
  baseline: string | null;
  verdict: Verdict;
  /** Change of the p75 against the baseline: 0.1 is 10 % slower. */
  change: number | null;
}

/** The measurements of one release or update that count from the same moment. */
class Sample {
  readonly values: number[] = [];
  readonly byUser = new Map<string, number[]>();
  firstSeen = Infinity;
  lastSeen = 0;
  private quantiles: { p50: number | null; p75: number | null; p95: number | null } | undefined;

  add(user: string | null, value: number, ts: number) {
    this.values.push(value);
    if (user !== null) {
      const own = this.byUser.get(user);
      if (own) own.push(value);
      else this.byUser.set(user, [value]);
    }
    this.firstSeen = Math.min(this.firstSeen, ts);
    this.lastSeen = Math.max(this.lastSeen, ts);
  }

  /** Only read once every measurement is in. */
  get percentiles() {
    if (!this.quantiles) {
      const sorted = this.values.sort((a, b) => a - b);
      this.quantiles = { p50: percentile(sorted, 0.5), p75: percentile(sorted, 0.75), p95: percentile(sorted, 0.95) };
    }
    return this.quantiles;
  }

  slowUsers(threshold: number) {
    let slow = 0;
    for (const own of this.byUser.values()) {
      const median = percentile(
        own.sort((a, b) => a - b),
        0.5,
      );
      if (median !== null && median > threshold) slow++;
    }
    return wilson(slow, this.byUser.size);
  }

  get summary() {
    return {
      users: this.byUser.size,
      samples: this.values.length,
      ...this.percentiles,
      firstSeen: this.firstSeen,
      lastSeen: this.lastSeen,
    };
  }
}

/** What a measurement counts from. Two of them only compare when they start at the same moment. */
type BySource = Map<string, Sample>;

const add = (sources: BySource, source: string, user: string | null, value: number, ts: number) => {
  let sample = sources.get(source);
  if (!sample) sources.set(source, (sample = new Sample()));
  sample.add(user, value, ts);
};
/** The source most measurements of a release have. The rest are left out instead of being mixed in. */
const mainSource = (sources: BySource) =>
  [...sources].sort((a, b) => b[1].values.length - a[1].values.length || a[0].localeCompare(b[0]))[0] as [string, Sample];

const FIRST: Comparison = { baseline: null, verdict: "baseline", change: null };

interface Candidate {
  name: string;
  source: string;
  sample: Sample;
}

/** Judges one release against the closest older one that has enough users. `older` goes from newest to oldest. */
const judge = ({ source, sample }: Candidate, older: Candidate[]): Comparison => {
  if (older.length === 0) return FIRST;
  const same = older.filter((x) => x.source === source);
  const base = same.find((x) => x.sample.byUser.size >= MIN_USERS) ?? same[0];
  if (!base) return { baseline: older[0]?.name ?? null, verdict: "incomparable", change: null };
  const before = base.sample.percentiles.p75;
  const after = sample.percentiles.p75;
  const change = before !== null && after !== null && before > 0 ? (after - before) / before : null;
  const result = { baseline: base.name, change: round(change, 4) };
  if (change === null || before === null || Math.min(sample.byUser.size, base.sample.byUser.size) < MIN_USERS)
    return { ...result, verdict: "insufficient" };
  const { low, high } = newcombe(base.sample.slowUsers(before), sample.slowUsers(before));
  if (low > 0 && change >= MIN_CHANGE) return { ...result, verdict: "regressed" };
  if (high < 0 && change <= -MIN_CHANGE) return { ...result, verdict: "improved" };
  return { ...result, verdict: "stable" };
};

interface Release {
  sources: BySource;
  updates: Map<string, BySource>;
}

export const createPerformanceReleases = (db: DB) => {
  const { all } = reader(db);

  /** When each update first reported this measurement, whatever the period, which gives their order. */
  const updateOrder = (appId: string, metric: string) =>
    new Map(
      all(
        "SELECT update_id, MIN(ts) ts FROM perf WHERE app_id = ? AND name = ? AND update_id IS NOT NULL GROUP BY update_id",
        appId,
        metric,
      ).map((x) => [String(x.update_id), Number(x.ts)]),
    );

  return (appId: string, r: Range, metric = DEFAULT_METRIC) => {
    // Only app.start says what it counts from. SDKs that do not say it count from their own start.
    const start = metric === "app.start";
    const rows: Row[] = all(
      `SELECT ts, value, user_key, platform, app_version, update_id${start ? ", json_extract(attrs, '$.source') source" : ""}
       FROM perf WHERE app_id = ? AND name = ? AND unit = 'ms' AND ts BETWEEN ? AND ?
       ${start ? "AND COALESCE(json_extract(attrs, '$.type'), 'cold') <> 'warm'" : ""}
       ORDER BY ts DESC LIMIT ${MAX_ROWS}`,
      appId,
      metric,
      r.from,
      r.to,
    );

    const platforms = new Map<string, Map<string, Release>>();
    for (const row of rows) {
      const platform = String(row.platform ?? UNKNOWN);
      const version = String(row.app_version ?? UNKNOWN);
      const source = start ? String(row.source ?? "sdk_init") : "";
      const user = row.user_key === null ? null : String(row.user_key);
      let releases = platforms.get(platform);
      if (!releases) platforms.set(platform, (releases = new Map()));
      let release = releases.get(version);
      if (!release) releases.set(version, (release = { sources: new Map(), updates: new Map() }));
      add(release.sources, source, user, Number(row.value), Number(row.ts));
      if (row.update_id === null) continue;
      const id = String(row.update_id);
      let update = release.updates.get(id);
      if (!update) release.updates.set(id, (update = new Map()));
      add(update, source, user, Number(row.value), Number(row.ts));
    }

    // One update per version is the one it shipped with, so there is nothing to compare.
    const updated = [...platforms.values()].some((releases) => [...releases.values()].some((x) => x.updates.size > 1));
    const order = updated ? updateOrder(appId, metric) : new Map<string, number>();
    const candidate = ([name, sources]: [string, BySource]): Candidate => {
      const [source, sample] = mainSource(sources);
      return { name, source, sample };
    };
    const updatesOf = ({ updates }: Release) =>
      updates.size < 2
        ? []
        : [...updates]
            .sort(([a], [b]) => (order.get(b) ?? 0) - (order.get(a) ?? 0) || a.localeCompare(b))
            .map(candidate)
            .map((x, i, list) => ({
              updateId: x.name,
              source: start ? x.source : null,
              ...x.sample.summary,
              comparison: judge(x, list.slice(i + 1)),
            }))
            .slice(0, MAX_UPDATES);

    return {
      metric,
      thresholds: { minUsers: MIN_USERS, minChange: MIN_CHANGE },
      /** The period had more measurements than are read, so only the newest count. */
      sampled: rows.length === MAX_ROWS,
      platforms: [...platforms]
        .map(([platform, releases]) => {
          const known = [...releases.keys()].filter((v) => v !== UNKNOWN).sort((a, b) => compareVersions(b, a));
          const ordered = known.map((version) => candidate([version, (releases.get(version) as Release).sources]));
          const list = ordered.map((x, i) => ({
            version: x.name,
            source: start ? x.source : null,
            ...x.sample.summary,
            comparison: judge(x, ordered.slice(i + 1)),
            updates: updatesOf(releases.get(x.name) as Release),
          }));
          const unversioned = releases.get(UNKNOWN);
          if (unversioned) {
            const { source, sample } = candidate([UNKNOWN, unversioned.sources]);
            list.push({
              version: UNKNOWN,
              source: start ? source : null,
              ...sample.summary,
              comparison: { baseline: null, verdict: "insufficient", change: null },
              updates: [],
            });
          }
          return {
            platform,
            samples: list.reduce((sum, x) => sum + x.samples, 0),
            regressions: list.filter((x) => x.comparison.verdict === "regressed").length,
            releases: list.slice(0, MAX_RELEASES),
          };
        })
        .sort((a, b) => b.samples - a.samples || a.platform.localeCompare(b.platform)),
    };
  };
};
