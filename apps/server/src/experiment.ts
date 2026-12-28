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

/** Wilson score interval for a proportion, at 95% unless `z` is another critical value. */
export const wilson = (converted: number, n: number, z = Z) => {
  const rate = converted / n;
  const d = 1 + (z * z) / n;
  const center = (rate + (z * z) / (2 * n)) / d;
  const radius = (z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / d;
  return { rate, low: Math.max(0, center - radius), high: Math.min(1, center + radius) };
};

type Arm = { rate: number; low: number; high: number };
/**
 * Newcombe's hybrid score interval (method 10) for the difference b − a of two proportions. They are independent unless
 * `correlation` says how much they could vary against each other at most, as when the same people are in both.
 */
export const newcombe = (a: Arm, b: Arm, correlation = 0) => {
  const delta = b.rate - a.rate;
  const radius = (x: number, y: number) => Math.sqrt(x * x + y * y + 2 * correlation * x * y);
  return {
    difference: delta,
    low: delta - radius(b.rate - b.low, a.high - a.rate),
    high: delta + radius(b.high - b.rate, a.rate - a.low),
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

/** Kahan-Babuska-Neumaier sum, the algorithm of SQLite's sum() on REAL values, so totals match it to the bit. */
class Sum {
  private sum = 0;
  private err = 0;
  add(x: number) {
    const t = this.sum + x;
    this.err += Math.abs(this.sum) > Math.abs(x) ? this.sum - t + x : x - t + this.sum;
    this.sum = t;
  }
  value() {
    return Number.isFinite(this.err) ? this.sum + this.err : this.sum;
  }
}

/**
 * The variant of an exposure as text, the way the JavaScript SDK sends it (`String(variant)`): text as is, numbers and
 * booleans converted, so `2` and `"2"` are one variant. json_extract reads JSON true as 1, hence the branch on json_type.
 * Any other value (missing, null, an object or an array) is no variant, and the exposure is left out (see cohortCte).
 */
const VARIANT_SQL = `CASE json_type(props,'$.variant')
      WHEN 'text' THEN json_extract(props,'$.variant')
      WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
      ELSE CAST(json_extract(props,'$.variant') AS TEXT) END`;

/**
 * The `exposures` and `cohort` CTEs of one experiment run, shared by conversion and guardrail queries. `cohort` has
 * one row per user: their first exposure inside the run (`ts`), its variant, and the end of their window (`until`).
 * `from` and `to` are the run bounds every joined table can also be limited to. Exposures without a usable variant
 * are skipped entirely: they neither place a user nor make a crossover, so a user joins at their first exposure with one.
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
    SELECT user_key,ts,${VARIANT_SQL} variant,
      row_number() OVER (PARTITION BY user_key ORDER BY ts, rowid) position
    FROM events WHERE app_id=? AND kind='track' AND name='experiment_exposure'
    AND user_key IS NOT NULL AND json_extract(props,'$.experiment')=? AND ts<=? AND (? IS NULL OR ts>=?)
    AND json_type(props,'$.variant') IN ('text','integer','real','true','false')
  ), cohort AS (
    SELECT user_key,ts,variant,CASE WHEN ? IS NULL THEN ? ELSE min(?, ts + ?) END until
    FROM exposures WHERE position=1 AND ts>=?
  )`,
    params: [app, key, to, runStart, runStart, window, to, to, window, from],
    from,
    to,
  };
};

/**
 * Conversion and revenue per variant for one experiment run.
 *
 * Each user joins the cohort at their first exposure with a variant inside the run (or, without a run start, their
 * first such exposure ever, which must fall inside the period). Conversions and production revenue count from that exposure until the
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
  // One statement, so SQLite reads the exposures once: the cohort (first, by variant, so the arms keep SQLite's
  // order), later exposures, and the goal events and production revenue of exposed users inside the run, read with
  // the app's name/time indexes. Windows are matched here: joining the cohort to events or revenue in SQL made
  // SQLite compare every converted user with every exposed user.
  const inCohort = "user_key IN (SELECT user_key FROM cohort)";
  const rows = db
    .prepare(
      `WITH ${cohort.sql}
  SELECT 0 source, user_key, variant, ts, until, NULL price FROM cohort
  UNION ALL SELECT 1, user_key, variant, NULL, NULL, NULL FROM exposures WHERE position > 1
  UNION ALL SELECT 2, user_key, NULL, ts, NULL, NULL FROM events
    WHERE app_id = ? AND kind = 'track' AND name = ? AND ts BETWEEN ? AND ? AND ${inCohort}
  UNION ALL SELECT 3, user_key, NULL, ts, NULL, price_usd FROM revenue_events
    WHERE app_id = ? AND ts BETWEEN ? AND ? AND coalesce(environment, 'PRODUCTION') = 'PRODUCTION' AND ${inCohort}
  ORDER BY source, variant`,
    )
    .all(...cohort.params, app, goal, cohort.from, cohort.to, app, cohort.from, cohort.to) as {
    source: 0 | 1 | 2 | 3;
    user_key: string;
    variant: string | null;
    ts: number | null;
    until: number | null;
    price: number | null;
  }[];
  const users = new Map<
    string,
    { variant: string; ts: number; until: number; converted: boolean; crossover: boolean; net?: Sum }
  >();
  for (const r of rows) {
    if (r.source === 0) {
      users.set(r.user_key, {
        variant: r.variant as string,
        ts: Number(r.ts),
        until: Number(r.until),
        converted: false,
        crossover: false,
      });
      continue;
    }
    const c = users.get(r.user_key);
    if (!c) continue;
    // A later exposure to another variant makes a crossover. Exposures without a variant never reach this point.
    if (r.source === 1) c.crossover ||= r.variant !== c.variant;
    else if (Number(r.ts) < c.ts || Number(r.ts) > c.until) continue;
    else if (r.source === 2) c.converted = true;
    else if (r.price !== null) (c.net ??= new Sum()).add(Number(r.price));
  }
  const totals = new Map<string, { users: number; converted: number; revenue: Sum; sq: Sum; crossovers: number }>();
  for (const c of users.values()) {
    let t = totals.get(c.variant);
    if (!t) totals.set(c.variant, (t = { users: 0, converted: 0, revenue: new Sum(), sq: new Sum(), crossovers: 0 }));
    t.users++;
    if (c.converted) t.converted++;
    if (c.crossover) t.crossovers++;
    if (c.net) {
      const net = c.net.value();
      t.revenue.add(net);
      t.sq.add(net * net);
    }
  }
  const arms = [...totals].map(([variant, t]) => {
    const row = { variant, users: t.users, converted: t.converted, revenue: t.revenue.value(), crossovers: t.crossovers };
    return { ...row, ...wilson(row.converted, row.users), arpu: row.revenue / row.users, sq: t.sq.value() };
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
