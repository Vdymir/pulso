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

type Param = string | number | null;

/**
 * The `exposures` and `cohort` CTEs of one experiment run, shared by conversion and guardrail queries. `cohort` has
 * one row per user: their first exposure inside the run (`ts`), its variant, and the end of their window (`until`).
 * `from` and `to` are the run bounds every joined table can also be limited to.
 */
export const cohortCte = (
  app: string,
  key: string,
  range: { from: number; to: number },
  options: Pick<ExperimentOptions, "start" | "end" | "windowMs"> = {},
): { sql: string; params: Param[]; from: number; to: number } => {
  const runStart = options.start ?? null;
  const from = options.start ?? range.from;
  const to = options.end ?? range.to;
  const window = options.windowMs ?? null;
  return {
    sql: `exposures AS (
    SELECT user_key,ts,json_extract(props,'$.variant') variant,
      row_number() OVER (PARTITION BY user_key ORDER BY ts, rowid) position
    FROM events WHERE app_id=? AND kind='track' AND name='experiment_exposure'
    AND user_key IS NOT NULL AND json_extract(props,'$.experiment')=? AND ts<=? AND (? IS NULL OR ts>=?)
  ), cohort AS (
    SELECT user_key,ts,variant,CASE WHEN ? IS NULL THEN ? ELSE min(?, ts + ?) END until
    FROM exposures WHERE position=1 AND ts>=? AND variant IS NOT NULL
  )`,
    params: [app, key, to, runStart, runStart, window, to, to, window, from],
    from,
    to,
  };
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
  const cohort = cohortCte(app, key, range, options);
  const rows = db
    .prepare(
      `WITH ${cohort.sql}, conversions AS (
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
    .all(...cohort.params, app, goal, app) as {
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

// ───────── Sample ratio mismatch ─────────

/** SRM alarm threshold. Strict on purpose: the check runs on every read, so a looser one would cry wolf. */
export const SRM_P_VALUE = 0.001;
/** The chi-square approximation needs at least this many expected users in every variant. */
export const SRM_MIN_EXPECTED = 5;

/** Natural logarithm of the gamma function (Lanczos approximation, g = 7). */
const logGamma = (z: number): number => {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const x = z - 1;
  let sum = c[0] as number;
  for (let i = 1; i < c.length; i++) sum += (c[i] as number) / (x + i);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(sum);
};

/** Regularized upper incomplete gamma function Q(a, x), by series below a + 1 and a continued fraction above. */
const gammaQ = (a: number, x: number): number => {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - logGamma(a));
  if (x < a + 1) {
    let term = 1 / a,
      sum = term;
    for (let n = 1; n < 1000 && Math.abs(term) > Math.abs(sum) * 1e-15; n++) {
      term *= x / (a + n);
      sum += term;
    }
    return Math.max(0, 1 - sum * front);
  }
  // Lentz's method for the continued fraction.
  const tiny = 1e-300;
  let b = x + 1 - a,
    c = 1 / tiny,
    d = 1 / b,
    h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.min(1, front * h);
};

/** Probability that a chi-square variable with `df` degrees of freedom is at least `statistic`. */
export const chiSquarePValue = (statistic: number, df: number) => (statistic <= 0 ? 1 : gammaQ(df / 2, statistic / 2));

/**
 * Sample ratio mismatch: a chi-square goodness-of-fit test of the exposed users per variant against the expected
 * traffic weights. Variants seen in exposures but missing from the weights are listed apart and left out of the test.
 */
export function sampleRatio(
  observed: readonly { variant: string; users: number }[],
  weights: readonly { name: string; weight: number }[],
) {
  const users = new Map(observed.map((o) => [o.variant, Number(o.users)]));
  const totalWeight = weights.reduce((sum, w) => sum + w.weight, 0);
  const total = weights.reduce((sum, w) => sum + (users.get(w.name) ?? 0), 0);
  const variants = weights.map((w) => {
    const count = users.get(w.name) ?? 0;
    const expectedShare = w.weight / totalWeight;
    return {
      variant: w.name,
      users: count,
      expectedUsers: total * expectedShare,
      expectedShare,
      observedShare: total > 0 ? count / total : 0,
    };
  });
  const checked = variants.length >= 2 && variants.every((v) => v.expectedUsers >= SRM_MIN_EXPECTED);
  const chiSquare = checked ? variants.reduce((sum, v) => sum + (v.users - v.expectedUsers) ** 2 / v.expectedUsers, 0) : null;
  const pValue = chiSquare === null ? null : chiSquarePValue(chiSquare, variants.length - 1);
  const known = new Set(weights.map((w) => w.name));
  return {
    checked,
    threshold: SRM_P_VALUE,
    users: total,
    chiSquare,
    degreesOfFreedom: variants.length - 1,
    pValue,
    mismatch: pValue !== null && pValue < SRM_P_VALUE,
    variants,
    /** Exposed users whose variant is not one of the expected ones. */
    unexpected: observed.filter((o) => !known.has(o.variant)).map((o) => ({ variant: o.variant, users: Number(o.users) })),
  };
}
export type SampleRatio = ReturnType<typeof sampleRatio>;
