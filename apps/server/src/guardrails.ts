// Guardrail metrics of an experiment: what a variant must not make worse while it moves the goal. Every metric is
// read per variant over the same cohort as the conversion (see cohortCte): from each user's first exposure in the
// run until the run end or their conversion window.
//
//   crashes  users with a fatal error / exposed users. Crashed sessions / sessions overlapping the window are shown
//            too, without an interval: sessions of one user are not independent.
//   errors   users with a non-fatal error / exposed users.
//   latency  p75 of a perf measurement (`app.start` by default). Tested as the share of "slow" users: users whose
//            median measurement is above the control's p75, so the control sits near (not exactly at) 25%.
//   refunds  production payers with a refund / production payers (users with a paid purchase in the window).
//
// The proportions get a 95% Wilson interval, and the difference with the control a 95% Newcombe interval. A variant
// is flagged "worse" when that interval is entirely above zero: on all four metrics, higher is worse.
import { z } from "zod";
import type { DB } from "./db.ts";
import { cohortCte, type ExperimentOptions, MIN_USERS_PER_ARM, newcombe, wilson } from "./experiment.ts";
import { percentile } from "./util.ts";

export const guardrailSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("crashes") }),
  z.object({ type: z.literal("errors") }),
  z.object({ type: z.literal("latency"), name: z.string().trim().min(1).max(120).default("app.start") }),
  z.object({ type: z.literal("refunds") }),
]);
export type Guardrail = z.infer<typeof guardrailSchema>;
export const DEFAULT_GUARDRAILS: Guardrail[] = [
  { type: "crashes" },
  { type: "errors" },
  { type: "latency", name: "app.start" },
  { type: "refunds" },
];
/** Each guardrail once; latency once per measurement name. */
export const guardrailId = (g: Guardrail) => (g.type === "latency" ? `latency:${g.name}` : g.type);

type Proportion = { variant: string; n: number; count: number };

/** Wilson interval per variant, Newcombe interval vs. the control, and the "worse" flag. */
const compare = <T extends Proportion>(rows: T[], control: string) => {
  const arm = (r: Proportion) => (r.n > 0 ? wilson(r.count, r.n) : null);
  const base = rows.find((r) => r.variant === control);
  const baseArm = base ? arm(base) : null;
  return rows.map((r) => {
    const own = arm(r);
    const isControl = r.variant === control;
    const diff = !isControl && own && baseArm ? newcombe(baseArm, own) : null;
    return {
      ...r,
      isControl,
      rate: own?.rate ?? null,
      low: own?.low ?? null,
      high: own?.high ?? null,
      vsControl: diff && {
        difference: diff.difference,
        low: diff.low,
        high: diff.high,
        lowSample: r.n < MIN_USERS_PER_ARM || (base?.n ?? 0) < MIN_USERS_PER_ARM,
      },
      worse: diff !== null && diff.low > 0,
    };
  });
};

/**
 * Guardrail metrics per variant for one experiment run. `variants` lists every expected variant, in order.
 *
 * The cohort is read once, then each metric reads its table over the run with the app's time index, keeping only
 * exposed users (`user_key IN cohort`, which SQLite answers with a temporary index), and matches each row to the
 * user's window here. Joining the cohort to those tables in SQL made SQLite compare every row with every user.
 */
export function guardrails(
  db: DB,
  app: string,
  key: string,
  range: { from: number; to: number },
  options: ExperimentOptions & { control: string },
  variants: readonly string[],
  list: readonly Guardrail[],
) {
  const cohort = cohortCte(app, key, range, options);
  const query = <T>(sql: string, ...params: (string | number | null)[]) =>
    db.prepare(`WITH ${cohort.sql} ${sql}`).all(...cohort.params, ...params) as T[];
  const exposed = new Map(
    query<{ user_key: string; variant: string; ts: number; until: number }>(
      "SELECT user_key, variant, ts, until FROM cohort",
    ).map((r) => [r.user_key, { variant: String(r.variant), ts: Number(r.ts), until: Number(r.until) }]),
  );
  /** The user's variant when `ts` (or the span from `start` to `end`) falls inside their window, else undefined. */
  const within = (user: string, start: number, end = start) => {
    const c = exposed.get(user);
    return c && end >= c.ts && start <= c.until ? c.variant : undefined;
  };
  const names = [...variants, ...[...new Set([...exposed.values()].map((c) => c.variant))].filter((v) => !variants.includes(v))];
  /** Users per variant in a set of user keys. */
  const tally = (users: Iterable<string>) => {
    const counts = new Map<string, number>();
    for (const user of users) {
      const variant = exposed.get(user)?.variant;
      if (variant !== undefined) counts.set(variant, (counts.get(variant) ?? 0) + 1);
    }
    return counts;
  };
  /** Per-variant proportions of users in `numerator` out of users in `denominator` (every exposed user by default). */
  const proportions = (numerator: Set<string>, denominator: Iterable<string> = exposed.keys()) => {
    const n = tally(denominator);
    const count = tally(numerator);
    return compare(
      names.map((variant) => ({ variant, n: n.get(variant) ?? 0, count: count.get(variant) ?? 0 })),
      options.control,
    );
  };
  const inCohort = "user_key IN (SELECT user_key FROM cohort)";

  let errorUsers: { crashed: Set<string>; errored: Set<string> } | undefined;
  const errors = () => {
    if (errorUsers) return errorUsers;
    errorUsers = { crashed: new Set(), errored: new Set() };
    // `+` keeps SQLite on the time index instead of looking every exposed user up.
    const rows = query<{ user_key: string; ts: number; fatal: number }>(
      `SELECT user_key, ts, fatal FROM errors WHERE app_id = ? AND ts BETWEEN ? AND ? AND +${inCohort}`,
      app,
      cohort.from,
      cohort.to,
    );
    for (const r of rows)
      if (within(r.user_key, Number(r.ts))) (Number(r.fatal) ? errorUsers.crashed : errorUsers.errored).add(r.user_key);
    return errorUsers;
  };

  const crashes = () => {
    const sessions = new Map<string, { sessions: number; crashed: number }>();
    const rows = query<{ user_key: string; started_at: number; last_seen: number; crashed: number }>(
      `SELECT user_key, started_at, last_seen, crashed FROM sessions WHERE app_id = ? AND last_seen >= ? AND started_at <= ? AND ${inCohort}`,
      app,
      cohort.from,
      cohort.to,
    );
    for (const r of rows) {
      const variant = within(r.user_key, Number(r.started_at), Number(r.last_seen));
      if (variant === undefined) continue;
      const s = sessions.get(variant) ?? { sessions: 0, crashed: 0 };
      s.sessions++;
      s.crashed += Number(r.crashed) ? 1 : 0;
      sessions.set(variant, s);
    }
    return proportions(errors().crashed).map((r) => {
      const s = sessions.get(r.variant) ?? { sessions: 0, crashed: 0 };
      return {
        ...r,
        sessions: s.sessions,
        crashedSessions: s.crashed,
        sessionRate: s.sessions > 0 ? s.crashed / s.sessions : null,
      };
    });
  };

  const latency = (name: string) => {
    const perUser = new Map<string, number[]>();
    const rows = query<{ user_key: string; ts: number; value: number }>(
      `SELECT user_key, ts, value FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? AND ${inCohort}`,
      app,
      name,
      cohort.from,
      cohort.to,
    );
    for (const r of rows) {
      if (within(r.user_key, Number(r.ts)) === undefined) continue;
      let own = perUser.get(r.user_key);
      if (!own) perUser.set(r.user_key, (own = []));
      own.push(Number(r.value));
    }
    const values = new Map<string, number[]>();
    for (const [user, own] of perUser) {
      const variant = exposed.get(user)?.variant as string;
      let all = values.get(variant);
      if (!all) values.set(variant, (all = []));
      for (const v of own) all.push(v);
    }
    const p75 = (variant: string) =>
      percentile(
        [...(values.get(variant) ?? [])].sort((a, b) => a - b),
        0.75,
      );
    const threshold = p75(options.control);
    const slow = new Set(
      [...perUser]
        .filter(
          ([, own]) =>
            threshold !== null &&
            (percentile(
              own.sort((a, b) => a - b),
              0.5,
            ) as number) > threshold,
        )
        .map(([u]) => u),
    );
    return {
      threshold,
      variants: proportions(slow, perUser.keys()).map((r) => {
        const own = p75(r.variant);
        return {
          ...r,
          measurements: values.get(r.variant)?.length ?? 0,
          p75: own,
          p75Difference: !r.isControl && own !== null && threshold !== null ? own - threshold : null,
        };
      }),
    };
  };

  const refunds = () => {
    const paid = new Set<string>();
    const refunded = new Set<string>();
    const rows = query<{ user_key: string; ts: number; price_usd: number }>(
      `SELECT user_key, ts, price_usd FROM revenue_events WHERE app_id = ? AND ts BETWEEN ? AND ?
       AND coalesce(environment, 'PRODUCTION') = 'PRODUCTION' AND ${inCohort}`,
      app,
      cohort.from,
      cohort.to,
    );
    for (const r of rows) {
      if (within(r.user_key, Number(r.ts)) === undefined) continue;
      if (Number(r.price_usd) > 0) paid.add(r.user_key);
      else if (Number(r.price_usd) < 0) refunded.add(r.user_key);
    }
    return proportions(new Set([...refunded].filter((u) => paid.has(u))), paid);
  };

  return list.map((g) => {
    const result =
      g.type === "crashes"
        ? { type: g.type, unit: "users" as const, variants: crashes() }
        : g.type === "errors"
          ? { type: g.type, unit: "users" as const, variants: proportions(errors().errored) }
          : g.type === "refunds"
            ? { type: g.type, unit: "payers" as const, variants: refunds() }
            : { type: g.type, unit: "users" as const, name: g.name, ...latency(g.name) };
    return { ...result, worse: result.variants.filter((v) => v.worse).map((v) => v.variant) };
  });
}
export type GuardrailResult = ReturnType<typeof guardrails>[number];
