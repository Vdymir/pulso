// Revenue and LTV by acquisition cohort: cumulative net production revenue per user by days since first seen.
//
// - First seen is a user's earliest session in Pulso (`MIN(sessions.started_at)` per user key), the same definition
//   the `first_seen` cohort condition and the new-users chart use.
// - Users are grouped by the UTC week (starting Monday) or month of their first session, or by the platform of that
//   session, and can be restricted to the current members of one saved cohort.
// - Revenue is RevenueCat production revenue linked to the user key: refunds are negative and netted, sandbox is
//   excluded. Revenue up to one day before first seen counts at D0 (clock skew between devices and RevenueCat);
//   anything earlier predates what Pulso knows about the user and is left out and counted.
// - Day mark Dk is the revenue in the first k + 1 days (24-hour windows from the first session). A user counts towards
//   Dk only once those k + 1 days have passed, so cells never extrapolate. A cell is `complete` when every user of
//   the group reached the mark.
import { DateTime, Option } from "effect";
import { z } from "zod";
import { compile, type Definition } from "./cohorts.ts";
import type { DB } from "./db.ts";
import { DAY, nowMillis } from "./util.ts";

export const DAY_MARKS = [0, 1, 7, 14, 30, 60, 90, 180, 365] as const;
export const LTV_GROUPS = ["week", "month", "platform"] as const;
export type LtvGroup = (typeof LTV_GROUPS)[number];
/** Default first-seen window when `from` is not given, in days ending at `to`. */
export const DEFAULT_DAYS = 180;
/** Longest first-seen window, so two years of cohorts can reach D365. */
export const MAX_DAYS = 731;
/** Revenue this long before a user's first session still counts at D0. */
const SKEW = DAY;

/** Epoch milliseconds of a YYYY-MM-DD date at 00:00 UTC, or null when it is not a calendar date. */
const parseDay = (s: string) => {
  const date = DateTime.make(`${s}T00:00:00Z`);
  return Option.isSome(date) && DateTime.formatIsoDateUtc(date.value) === s ? DateTime.toEpochMillis(date.value) : null;
};
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  .refine((s) => parseDay(s) !== null, { message: "not a calendar date" });

export const ltvQuerySchema = z
  .object({
    group: z.enum(LTV_GROUPS).default("week"),
    /** ID of a saved cohort: only its current members are included. */
    cohort: z.string().trim().min(1).max(64).optional(),
    /** First-seen dates, inclusive, in UTC. `from` is moved back to the start of its week or month. */
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to && q.from > q.to) ctx.addIssue({ code: "custom", path: ["from"], message: "from is after to" });
  });
export type LtvQuery = z.infer<typeof ltvQuerySchema>;

export interface LtvMark {
  day: number;
  /** Users of the group who reached this mark: the denominator of `revenuePerUser`. */
  users: number;
  /** Whether every user of the group reached the mark. Incomplete cells only describe the earliest users. */
  complete: boolean;
  /** Net revenue of those users up to the mark, or null without revenue data. */
  netRevenue: number | null;
  /** `netRevenue / users`, or null when nobody reached the mark or there is no revenue data. */
  revenuePerUser: number | null;
  /** Users who reached the mark and had made a production purchase by then. */
  payingUsers: number;
}

export interface LtvGroupRow {
  /** Week start (YYYY-MM-DD, a Monday), month (YYYY-MM), platform name or "all" for the total. */
  key: string;
  users: number;
  /** Users with at least one production purchase to date. */
  payingUsers: number;
  payingConversion: number | null;
  /** Net production revenue of the group to date, or null without revenue data. */
  netRevenue: number | null;
  /** Net revenue to date / users. Groups of different ages are not comparable: use the day marks for that. */
  arpu: number | null;
  /** Net revenue to date / paying users. */
  arppu: number | null;
  marks: LtvMark[];
}

export interface LtvReport {
  group: LtvGroup;
  /** Effective first-seen window, inclusive (UTC dates). */
  from: string;
  to: string;
  cohort: { id: string; name: string } | null;
  marks: readonly number[];
  computedAt: number;
  revenueData: {
    /** Whether any RevenueCat event, production or sandbox, ever reached this app. */
    connected: boolean;
    productionEvents: number;
    lastEventAt: number | null;
    /** Production revenue events of included users dated more than a day before their first session. */
    excludedBeforeFirstSeen: number;
  };
  total: LtvGroupRow;
  groups: LtvGroupRow[];
}

/** Evaluation time and first-seen window, as UTC day starts (`to` inclusive). */
export type LtvWindow = { at: number; from: number; to: number };

const round = (n: number, digits: number) => Number(n.toFixed(digits));
const ratio = (part: number, total: number, digits = 4) => (total > 0 ? round(part / total, digits) : null);
const isoDay = (ms: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(ms));
const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
/** Monday 00:00 UTC of the week of `ms`. 1970-01-01 was a Thursday. */
const weekStart = (ms: number) => {
  const day = Math.floor(ms / DAY);
  return (day - ((day + 3) % 7)) * DAY;
};
const monthStart = (ms: number) => DateTime.toEpochMillis(DateTime.startOf(DateTime.makeUnsafe(ms), "month"));

type Acc = {
  users: number;
  payers: number;
  net: number;
  mature: number[];
  cumulative: number[];
  payersAt: number[];
};
const emptyAcc = (): Acc => ({
  users: 0,
  payers: 0,
  net: 0,
  mature: DAY_MARKS.map(() => 0),
  cumulative: DAY_MARKS.map(() => 0),
  payersAt: DAY_MARKS.map(() => 0),
});

const toRow = (key: string, a: Acc, hasRevenue: boolean): LtvGroupRow => ({
  key,
  users: a.users,
  payingUsers: a.payers,
  payingConversion: ratio(a.payers, a.users),
  netRevenue: hasRevenue ? round(a.net, 2) : null,
  arpu: hasRevenue && a.users > 0 ? round(a.net / a.users, 3) : null,
  arppu: hasRevenue && a.payers > 0 ? round(a.net / a.payers, 2) : null,
  marks: DAY_MARKS.map((day, i) => {
    const users = a.mature[i] ?? 0;
    const net = a.cumulative[i] ?? 0;
    return {
      day,
      users,
      complete: a.users > 0 && users === a.users,
      netRevenue: hasRevenue ? round(net, 2) : null,
      revenuePerUser: hasRevenue && users > 0 ? round(net / users, 3) : null,
      payingUsers: a.payersAt[i] ?? 0,
    };
  }),
});

export const createLtv = (db: DB, now: () => number = nowMillis) => {
  const q = {
    // Each user's first session and its platform (SQLite returns the bare column from the MIN row).
    firsts: db.prepare(
      `SELECT user_key, MIN(started_at) first_seen, platform FROM sessions
       WHERE app_id = ? AND user_key IS NOT NULL GROUP BY user_key HAVING first_seen >= ? AND first_seen < ?`,
    ),
    revenue: db.prepare(
      `SELECT user_key, ts, price_usd FROM revenue_events
       WHERE app_id = ? AND ts <= ? AND user_key IS NOT NULL AND price_usd <> 0
         AND (environment IS NULL OR environment = 'PRODUCTION')`,
    ),
    status: db.prepare(
      `SELECT COUNT(*) total, SUM(CASE WHEN environment IS NULL OR environment = 'PRODUCTION' THEN 1 ELSE 0 END) production,
              MAX(CASE WHEN environment IS NULL OR environment = 'PRODUCTION' THEN ts END) last_at
       FROM revenue_events WHERE app_id = ?`,
    ),
  };

  /** Keys of the current members of a saved cohort definition. */
  const memberKeys = (appId: string, definition: Definition, at: number) => {
    const { sql, params } = compile(appId, definition, at);
    const rows = db.prepare(`SELECT user_key FROM (${sql})`).all(...params) as { user_key: string }[];
    return new Set(rows.map((r) => r.user_key));
  };

  /**
   * The first-seen window of a query: `to` defaults to today and never passes it, `from` defaults to 180 days before
   * `to` and moves back to the start of its week or month. Null when the window is longer than MAX_DAYS.
   */
  const resolveWindow = (query: LtvQuery): LtvWindow | null => {
    const at = now();
    const today = dayStart(at);
    const to = Math.min((query.to === undefined ? null : parseDay(query.to)) ?? today, today);
    const requestedFrom = (query.from === undefined ? null : parseDay(query.from)) ?? to - (DEFAULT_DAYS - 1) * DAY;
    const start = query.group === "week" ? weekStart : query.group === "month" ? monthStart : dayStart;
    const from = Math.min(start(requestedFrom), to);
    return (to - from) / DAY + 1 > MAX_DAYS ? null : { at, from, to };
  };

  const report = (
    appId: string,
    query: LtvQuery,
    { at, from, to }: LtvWindow,
    cohort: { id: string; name: string; definition: Definition } | null = null,
  ): LtvReport => {
    const end = to + DAY;

    const status = q.status.get(appId) as { total: number; production: number | null; last_at: number | null };
    const hasRevenue = Number(status.total) > 0;

    const members = cohort ? memberKeys(appId, cohort.definition, at) : null;
    type User = { firstSeen: number; group: string; revenue: { day: number; amount: number }[] };
    const users = new Map<string, User>();
    for (const row of q.firsts.iterate(appId, from, end) as Iterable<{
      user_key: string;
      first_seen: number;
      platform: string | null;
    }>) {
      if (members && !members.has(row.user_key)) continue;
      const firstSeen = Number(row.first_seen);
      const group =
        query.group === "platform"
          ? (row.platform ?? "unknown")
          : query.group === "month"
            ? isoDay(monthStart(firstSeen)).slice(0, 7)
            : isoDay(weekStart(firstSeen));
      users.set(row.user_key, { firstSeen, group, revenue: [] });
    }

    let excluded = 0;
    if (hasRevenue && users.size > 0) {
      // All of the app's production revenue, not only the window's: purchases that predate a user's first session
      // must be seen to be counted as excluded.
      for (const r of q.revenue.iterate(appId, at) as Iterable<{
        user_key: string;
        ts: number;
        price_usd: number;
      }>) {
        const user = users.get(r.user_key);
        if (!user) continue;
        const offset = Number(r.ts) - user.firstSeen;
        if (offset < -SKEW) {
          excluded++;
          continue;
        }
        user.revenue.push({ day: Math.max(0, Math.floor(offset / DAY)), amount: Number(r.price_usd) });
      }
    }

    const total = emptyAcc();
    const groups = new Map<string, Acc>();
    for (const user of users.values()) {
      const acc = groups.get(user.group) ?? emptyAcc();
      groups.set(user.group, acc);
      // Days completed since the first session: Dk needs k + 1 of them.
      const age = Math.floor((at - user.firstSeen) / DAY);
      const paidOn = user.revenue.filter((r) => r.amount > 0).reduce((min, r) => Math.min(min, r.day), Infinity);
      const net = user.revenue.reduce((sum, r) => sum + r.amount, 0);
      for (const a of [acc, total]) {
        a.users++;
        a.net += net;
        if (paidOn !== Infinity) a.payers++;
        DAY_MARKS.forEach((mark, i) => {
          if (age < mark + 1) return;
          a.mature[i] = (a.mature[i] ?? 0) + 1;
          a.cumulative[i] = (a.cumulative[i] ?? 0) + user.revenue.reduce((sum, r) => (r.day <= mark ? sum + r.amount : sum), 0);
          if (paidOn <= mark) a.payersAt[i] = (a.payersAt[i] ?? 0) + 1;
        });
      }
    }

    const rows = [...groups.entries()].map(([key, acc]) => toRow(key, acc, hasRevenue));
    rows.sort((a, b) =>
      query.group === "platform" ? b.users - a.users || a.key.localeCompare(b.key) : a.key.localeCompare(b.key),
    );
    return {
      group: query.group,
      from: isoDay(from),
      to: isoDay(to),
      cohort: cohort ? { id: cohort.id, name: cohort.name } : null,
      marks: DAY_MARKS,
      computedAt: at,
      revenueData: {
        connected: hasRevenue,
        productionEvents: Number(status.production ?? 0),
        lastEventAt: status.last_at === null ? null : Number(status.last_at),
        excludedBeforeFirstSeen: excluded,
      },
      total: toRow("all", total, hasRevenue),
      groups: rows,
    };
  };

  return { resolveWindow, report };
};
export type Ltv = ReturnType<typeof createLtv>;
