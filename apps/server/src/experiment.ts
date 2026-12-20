import type { DB } from "./db.ts";

const Z = 1.96;
/** Below this many users per arm the dashboard warns that intervals are still wide. */
export const MIN_USERS_PER_ARM = 100;

export type ExperimentOptions = {
  /** Run start (ms). Exposures before it are ignored, so a reused flag key starts a fresh cohort. */
  start?: number | undefined;
  /** Run end (ms). Exposures, conversions and revenue after it are ignored. */
  end?: number | undefined;
  /** Count conversions and revenue only this long after each user's exposure. */
  windowMs?: number | undefined;
  /** Variant to compare against. Defaults to "control" when present, else the first variant. */
  control?: string | undefined;
};

/** Wilson score interval for a proportion. */
export const wilson = (converted: number, n: number) => {
  const rate = converted / n;
  const d = 1 + (Z * Z) / n;
  const center = (rate + (Z * Z) / (2 * n)) / d;
  const radius = (Z * Math.sqrt((rate * (1 - rate)) / n + (Z * Z) / (4 * n * n))) / d;
  return { rate, low: Math.max(0, center - radius), high: Math.min(1, center + radius) };
};

type Arm = { rate: number; low: number; high: number };
/** Newcombe's hybrid score interval (method 10) for the difference b − a of two independent proportions. */
export const newcombe = (a: Arm, b: Arm) => {
  const delta = b.rate - a.rate;
  return {
    difference: delta,
    low: delta - Math.hypot(b.rate - b.low, a.high - a.rate),
    high: delta + Math.hypot(b.high - b.rate, a.rate - a.low),
  };
};

/** Normal (Welch) interval for a difference of means from per-arm sums and sums of squares. */
const meanDifference = (a: { n: number; sum: number; sq: number }, b: { n: number; sum: number; sq: number }) => {
  const mean = (x: typeof a) => x.sum / x.n;
  const variance = (x: typeof a) => (x.n > 1 ? Math.max(0, (x.sq - x.n * mean(x) ** 2) / (x.n - 1)) : 0);
  const delta = mean(b) - mean(a);
  const se = Math.sqrt(variance(a) / a.n + variance(b) / b.n);
  return { difference: delta, low: delta - Z * se, high: delta + Z * se };
};

/**
 * Conversion and revenue per variant for one experiment run.
 *
 * Each user joins the cohort at their first exposure inside the run (or, without a run start, their first exposure
 * ever, which must fall inside the period). Conversions and production revenue count from that exposure until the
 * run end, optionally limited to a window. Users who later saw another variant stay in their first variant and are
 * reported as `crossovers`.
 */
export function experiment(
  db: DB,
  app: string,
  key: string,
  goal: string,
  range: { from: number; to: number },
  options: ExperimentOptions = {},
) {
  const runStart = options.start ?? null;
  const from = options.start ?? range.from;
  const to = options.end ?? range.to;
  const window = options.windowMs ?? null;
  const rows = db
    .prepare(
      `WITH exposures AS (
    SELECT user_key,ts,json_extract(props,'$.variant') variant,
      row_number() OVER (PARTITION BY user_key ORDER BY ts, rowid) position
    FROM events WHERE app_id=? AND kind='track' AND name='experiment_exposure'
    AND user_key IS NOT NULL AND json_extract(props,'$.experiment')=? AND ts<=? AND (? IS NULL OR ts>=?)
  ), cohort AS (
    SELECT user_key,ts,variant,CASE WHEN ? IS NULL THEN ? ELSE min(?, ts + ?) END until
    FROM exposures WHERE position=1 AND ts>=? AND variant IS NOT NULL
  ), conversions AS (
    SELECT DISTINCT c.user_key FROM cohort c JOIN events e ON e.user_key=c.user_key
    WHERE e.app_id=? AND e.kind='track' AND e.name=? AND e.ts BETWEEN c.ts AND c.until
  ), purchases AS (
    SELECT c.user_key,sum(r.price_usd) net FROM cohort c JOIN revenue_events r ON r.user_key=c.user_key
    WHERE r.app_id=? AND coalesce(r.environment,'PRODUCTION')='PRODUCTION' AND r.ts BETWEEN c.ts AND c.until
    GROUP BY c.user_key
  ), crossovers AS (
    SELECT DISTINCT c.user_key FROM cohort c JOIN exposures x ON x.user_key=c.user_key
    WHERE x.position>1 AND x.variant IS NOT c.variant
  )
  SELECT c.variant,count(*) users,count(g.user_key) converted,coalesce(sum(p.net),0) revenue,
    coalesce(sum(p.net*p.net),0) revenue_sq,count(x.user_key) crossovers
  FROM cohort c LEFT JOIN conversions g USING(user_key) LEFT JOIN purchases p USING(user_key)
    LEFT JOIN crossovers x USING(user_key)
  GROUP BY c.variant ORDER BY c.variant`,
    )
    .all(app, key, to, runStart, runStart, window, to, to, window, from, app, goal, app) as {
    variant: string;
    users: number;
    converted: number;
    revenue: number;
    revenue_sq: number;
    crossovers: number;
  }[];
  const arms = rows.map(({ revenue_sq, ...row }) => {
    const n = Number(row.users);
    return { ...row, ...wilson(Number(row.converted), n), arpu: Number(row.revenue) / n, sq: Number(revenue_sq) };
  });
  const control =
    arms.find((a) => a.variant === options.control) ??
    (options.control === undefined ? (arms.find((a) => a.variant === "control") ?? arms[0]) : undefined);
  return arms.map(({ sq, ...arm }) => {
    const isControl = control !== undefined && arm.variant === control.variant;
    if (!control || isControl) return { ...arm, isControl, vsControl: null };
    const diff = newcombe(control, arm);
    const revenue = meanDifference(
      { n: control.users, sum: Number(control.revenue), sq: control.sq },
      { n: arm.users, sum: Number(arm.revenue), sq },
    );
    return {
      ...arm,
      isControl,
      vsControl: {
        control: control.variant,
        ...diff,
        relativeLift: control.rate > 0 ? diff.difference / control.rate : null,
        significant: diff.low > 0 || diff.high < 0,
        lowSample: arm.users < MIN_USERS_PER_ARM || control.users < MIN_USERS_PER_ARM,
        arpuDifference: revenue.difference,
        arpuLow: revenue.low,
        arpuHigh: revenue.high,
      },
    };
  });
}
