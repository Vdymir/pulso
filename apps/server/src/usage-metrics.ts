import type { DB } from "./db.ts";
import { createExplore } from "./explore.ts";
import { fillDays, isoDay, ratio, round, reader, type Range } from "./metrics-base.ts";
import { DAY, nowMillis } from "./util.ts";

/** Sessions, active users, events, funnels and retention. */
export const createUsageMetrics = (db: DB) => {
  const { all, get } = reader(db);
  const explore = createExplore(db);
  /** Session totals of the sessions started in [from, to]. */
  const sessionTotals = (appId: string, from: number, to: number) =>
    get(
      `SELECT COUNT(*) sessions, COUNT(DISTINCT user_key) users, SUM(crashed) crashed,
              COUNT(DISTINCT CASE WHEN crashed = 1 THEN user_key END) crashed_users,
              AVG(MAX(duration_ms, last_seen - started_at)) avg_duration
       FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ?`,
      appId,
      from,
      to,
    );
  const crashFreeRate = (sessions: number, crashed: number) => (sessions > 0 ? ratio(sessions - crashed, sessions) : null);

  /** The session KPIs of `usage`, without its daily series and all-time queries. */
  const sessionSummary = (appId: string, from: number, to: number) => {
    const k = sessionTotals(appId, from, to);
    const sessions = Number(k.sessions ?? 0);
    return {
      activeUsers: Number(k.users ?? 0),
      sessions,
      crashFreeSessions: crashFreeRate(sessions, Number(k.crashed ?? 0)),
    };
  };

  const usage = (appId: string, r: Range) => {
    const k = sessionTotals(appId, r.from, r.to);
    const active = (ms: number) =>
      Number(get("SELECT COUNT(DISTINCT user_key) n FROM sessions WHERE app_id = ? AND last_seen >= ?", appId, r.to - ms).n ?? 0);
    const newUsers = all(
      `SELECT f / ${DAY} day, COUNT(*) users FROM (
         SELECT user_key, MIN(started_at) f FROM sessions WHERE app_id = ? AND user_key IS NOT NULL GROUP BY user_key
       ) WHERE f BETWEEN ? AND ? GROUP BY day`,
      appId,
      r.from,
      r.to,
    );
    const daily = all(
      `SELECT started_at / ${DAY} day, COUNT(DISTINCT user_key) users, COUNT(*) sessions, SUM(crashed) crashed
       FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ? GROUP BY day`,
      appId,
      r.from,
      r.to,
    );
    const newByDay = new Map(newUsers.map((x) => [Number(x.day), Number(x.users)]));
    const sessions = Number(k.sessions ?? 0);
    const users = Number(k.users ?? 0);
    return {
      kpis: {
        activeUsers: users,
        dau: active(DAY),
        wau: active(7 * DAY),
        mau: active(30 * DAY),
        newUsers: newUsers.reduce((s, x) => s + Number(x.users), 0),
        sessions,
        avgSessionSec: round(Number(k.avg_duration ?? 0) / 1000, 1),
        crashFreeSessions: crashFreeRate(sessions, Number(k.crashed ?? 0)),
        crashFreeUsers: users > 0 ? ratio(users - Number(k.crashed_users ?? 0), users) : null,
      },
      daily: fillDays(
        r,
        daily.map((d) => ({ ...d, newUsers: newByDay.get(Number(d.day)) ?? 0 })),
        () => ({ users: 0, sessions: 0, crashed: 0, newUsers: 0 }),
      ),
    };
  };

  const breakdown = (appId: string, r: Range, column: "platform" | "app_version") =>
    all(
      `SELECT COALESCE(${column}, 'unknown') value, COUNT(*) sessions, COUNT(DISTINCT user_key) users,
              1.0 - CAST(SUM(crashed) AS REAL) / COUNT(*) crash_free
       FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ?
       GROUP BY value ORDER BY sessions DESC LIMIT 15`,
      appId,
      r.from,
      r.to,
    ).map((x) => ({ ...x, crash_free: round(x.crash_free, 4) }));

  /**
   * `byTime` makes SQLite read only the range (the events_app_ts index) instead of every event of that kind the
   * app ever sent, which pays off for a range of a few days.
   */
  const topEvents = (appId: string, r: Range, kind: "track" | "screen", limit = 10, byTime = false) =>
    all(
      `SELECT name, COUNT(*) count, COUNT(DISTINCT user_key) users, MAX(ts) last_seen
       FROM events WHERE app_id = ? AND ${byTime ? "+kind" : "kind"} = ? AND ts BETWEEN ? AND ?
       GROUP BY name ORDER BY count DESC, name LIMIT ?`,
      appId,
      kind,
      r.from,
      r.to,
      limit,
    );

  /** Tracked events with one name in [from, to]. */
  const eventCount = (appId: string, name: string, from: number, to: number) =>
    Number(
      get(
        "SELECT COUNT(*) n FROM events WHERE app_id = ? AND kind = 'track' AND name = ? AND ts BETWEEN ? AND ?",
        appId,
        name,
        from,
        to,
      ).n ?? 0,
    );

  const eventDetail = (appId: string, name: string, r: Range, prop?: string) => {
    const daily = all(
      `SELECT ts / ${DAY} day, COUNT(*) count, COUNT(DISTINCT user_key) users
       FROM events WHERE app_id = ? AND kind IN ('track', 'screen') AND name = ? AND ts BETWEEN ? AND ? GROUP BY day`,
      appId,
      name,
      r.from,
      r.to,
    );
    const props = all(
      `SELECT DISTINCT j.key FROM (SELECT props FROM events WHERE app_id = ? AND name = ? AND props IS NOT NULL ORDER BY ts DESC LIMIT 500) e,
       json_each(e.props) j`,
      appId,
      name,
    ).map((x) => String(x.key));
    const values = prop
      ? all(
          `SELECT COALESCE(json_extract(props, '$."' || ? || '"'), '(empty)') value, COUNT(*) count, COUNT(DISTINCT user_key) users
           FROM events WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? GROUP BY value ORDER BY count DESC LIMIT 20`,
          JSON.stringify(prop).slice(1, -1),
          appId,
          name,
          r.from,
          r.to,
        )
      : [];
    return { name, daily: fillDays(r, daily, () => ({ count: 0, users: 0 })), props, values };
  };

  /**
   * Closed funnel over plain event names: each user counts once, at the furthest step reached by any attempt (see
   * `userProgress`). Advanced options (open mode, step filters, breakdowns) live in `explore.ts`.
   */
  const funnel = (appId: string, steps: string[], r: Range, windowMs: number) =>
    explore.funnel(appId, { steps, days: r.days, windowHours: windowMs / 3_600_000, mode: "closed" }, r);

  /** Weekly cohorts: share of each cohort active N weeks later (one pass, O(sessions)). */
  const retention = (appId: string, weeks: number) => {
    const W = 7 * DAY;
    const current = Math.floor(nowMillis() / W);
    const firstCohort = current - (weeks - 1);
    const rows = db
      .prepare("SELECT user_key, started_at FROM sessions WHERE app_id = ? AND user_key IS NOT NULL ORDER BY user_key")
      .iterate(appId) as Iterable<{ user_key: string; started_at: number }>;
    const cohorts = new Map<number, number[]>();
    const finish = (weeksActive: Set<number>) => {
      const first = Math.min(...weeksActive);
      if (first < firstCohort) return;
      const counts = cohorts.get(first) ?? [];
      for (const w of weeksActive) counts[w - first] = (counts[w - first] ?? 0) + 1;
      cohorts.set(first, counts);
    };
    let user: string | null = null;
    let active = new Set<number>();
    for (const row of rows) {
      if (row.user_key !== user) {
        if (user !== null) finish(active);
        user = row.user_key;
        active = new Set();
      }
      active.add(Math.floor(row.started_at / W));
    }
    if (user !== null) finish(active);
    return [...cohorts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([cohort, counts]) => ({
        week: isoDay((cohort * W) / DAY),
        size: counts[0] ?? 0,
        retention: Array.from({ length: current - cohort + 1 }, (_, k) => ratio(counts[k] ?? 0, counts[0] ?? 0)),
      }));
  };

  return { sessionSummary, usage, breakdown, topEvents, eventCount, eventDetail, funnel, retention };
};
