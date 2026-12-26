import { type DB, parse } from "./db.ts";
import { createIssueMetrics } from "./issue-metrics.ts";
import { type Range, reader, round } from "./metrics-base.ts";
import { type Module, modulesOf } from "./modules.ts";
import { createPerformanceMetrics } from "./performance-metrics.ts";
import { createRevenueMetrics } from "./revenue-metrics.ts";
import { createUsageMetrics } from "./usage-metrics.ts";
import { DAY } from "./util.ts";

export { rangeOf, type Row } from "./metrics-base.ts";

/** Dashboard queries. Days are UTC. Each area has its own file; the views that combine them are here. */
export const createMetrics = (db: DB) => {
  const { all, get } = reader(db);
  const { sessionSummary, usage, breakdown, topEvents, eventCount, eventDetail, funnel, retention } = createUsageMetrics(db);
  const { payerAlerts, issues, newIssues, issueDetail } = createIssueMetrics(db);
  const { performance, traces, trace } = createPerformanceMetrics(db);
  const { subscriptions, revenue, netRevenue } = createRevenueMetrics(db);

  const overview = (appId: string, r: Range) => {
    const u = usage(appId, r);
    const rev = revenue(appId, r);
    const errors = get(
      `SELECT COUNT(*) events, SUM(fatal) fatal, COUNT(DISTINCT issue_id) issues FROM errors WHERE app_id = ? AND ts BETWEEN ? AND ?`,
      appId,
      r.from,
      r.to,
    );
    const errorsDaily = all(
      `SELECT ts / ${DAY} day, COUNT(*) errors, SUM(fatal) fatal FROM errors WHERE app_id = ? AND ts BETWEEN ? AND ? GROUP BY day`,
      appId,
      r.from,
      r.to,
    );
    const errByDay = new Map(errorsDaily.map((x) => [x.day as number, x]));
    // Coverage: how much of the period's data can be attributed to a user, and so enters user-based metrics.
    const sessionCoverage = get(
      `SELECT COUNT(*) sessions, COUNT(user_key) with_user,
              COUNT(DISTINCT user_key) users, COUNT(DISTINCT CASE WHEN user_key NOT LIKE 'anon:%' THEN user_key END) identified_users
       FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ?`,
      appId,
      r.from,
      r.to,
    );
    const eventCoverage = get(
      "SELECT COUNT(*) events, COUNT(user_key) with_user FROM events WHERE app_id = ? AND ts BETWEEN ? AND ?",
      appId,
      r.from,
      r.to,
    );
    const revByDay = new Map(rev.daily.map((x) => [x.day, x]));
    return {
      kpis: {
        ...u.kpis,
        errors: Number(errors.events ?? 0),
        fatalErrors: Number(errors.fatal ?? 0),
        openIssues: Number(
          get("SELECT COUNT(*) n FROM issues WHERE app_id = ? AND status IN ('open', 'regressed')", appId).n ?? 0,
        ),
        newFeedback: Number(get("SELECT COUNT(*) n FROM feedback WHERE app_id = ? AND status = 'new'", appId).n ?? 0),
        netRevenue: rev.kpis.netRevenue,
        mrr: rev.kpis.mrr,
        activeSubscriptions: rev.kpis.activeSubscriptions,
        arpu: rev.kpis.arpu,
      },
      daily: u.daily.map((d, i) => {
        const dayNumber = r.from / DAY + i;
        return {
          ...d,
          errors: Number(errByDay.get(dayNumber)?.errors ?? 0),
          // Sales. Refunds are negative, so both add up to the net revenue of the day.
          revenue: revByDay.get(d.day)?.revenue ?? 0,
          refunds: revByDay.get(d.day)?.refunds ?? 0,
        };
      }),
      coverage: {
        sessions: Number(sessionCoverage.sessions ?? 0),
        sessionsWithUser: Number(sessionCoverage.with_user ?? 0),
        users: Number(sessionCoverage.users ?? 0),
        identifiedUsers: Number(sessionCoverage.identified_users ?? 0),
        events: Number(eventCoverage.events ?? 0),
        eventsWithUser: Number(eventCoverage.with_user ?? 0),
        ...rev.coverage,
      },
      topEvents: topEvents(appId, r, "track"),
      topScreens: topEvents(appId, r, "screen"),
      platforms: breakdown(appId, r, "platform"),
      versions: breakdown(appId, r, "app_version"),
    };
  };

  /** Totals across apps. `appIds` limits it to the apps a principal can reach (null = every app). */
  const portfolio = (r: Range, appIds: readonly string[] | null = null) => {
    const apps = all("SELECT id, name, modules, created_at FROM apps ORDER BY created_at").filter(
      (a) => appIds === null || appIds.includes(a.id as string),
    );
    const rows = apps.map((a) => {
      const u = usage(a.id, r);
      const rev = revenue(a.id, r);
      return {
        id: a.id,
        name: a.name,
        modules: modulesOf({ modules: (a.modules ?? null) as string | null }),
        activeUsers: u.kpis.activeUsers,
        mau: u.kpis.mau,
        sessions: u.kpis.sessions,
        crashFreeSessions: u.kpis.crashFreeSessions,
        netRevenue: rev.kpis.netRevenue ?? 0,
        mrr: rev.kpis.mrr ?? 0,
        activeSubscriptions: rev.kpis.activeSubscriptions,
        arpu: rev.kpis.arpu,
        openIssues: Number(
          get("SELECT COUNT(*) n FROM issues WHERE app_id = ? AND status IN ('open', 'regressed')", a.id).n ?? 0,
        ),
        newFeedback: Number(get("SELECT COUNT(*) n FROM feedback WHERE app_id = ? AND status = 'new'", a.id).n ?? 0),
        daily: u.daily.map((d, i) => ({
          day: d.day,
          users: d.users,
          revenue: rev.daily[i]?.revenue ?? 0,
          refunds: rev.daily[i]?.refunds ?? 0,
        })),
      };
    });
    // A total never adds what an app hides, or it would not match the figures shown beside it.
    const sum = (module: Module, k: "netRevenue" | "mrr" | "activeUsers" | "activeSubscriptions") =>
      round(rows.reduce((s, x) => s + (x.modules.includes(module) ? Number(x[k] ?? 0) : 0), 0));
    return {
      totals: {
        netRevenue: sum("revenue", "netRevenue"),
        mrr: sum("revenue", "mrr"),
        activeUsers: sum("analytics", "activeUsers"),
        activeSubscriptions: sum("revenue", "activeSubscriptions"),
      },
      apps: rows,
    };
  };

  /** Timeline of one user: events, errors and purchases (support and debugging). */
  const userTimeline = (appId: string, userKey: string) => {
    const profile = get("SELECT * FROM users WHERE app_id = ? AND user_id = ?", appId, userKey);
    const s = get(
      `SELECT COUNT(*) sessions, MIN(started_at) first_seen, MAX(last_seen) last_seen, SUM(crashed) crashes,
              GROUP_CONCAT(DISTINCT platform) platforms, GROUP_CONCAT(DISTINCT app_version) versions
       FROM (SELECT * FROM sessions WHERE app_id = ? AND user_key = ? ORDER BY started_at)`,
      appId,
      userKey,
    );
    const timeline = all(
      `SELECT * FROM (
         SELECT ts, kind, name AS title, props AS detail, session_id FROM events WHERE app_id = ? AND user_key = ?
         UNION ALL SELECT ts, CASE WHEN fatal = 1 THEN 'crash' ELSE 'error' END, type || ': ' || message, issue_id, session_id FROM errors WHERE app_id = ? AND user_key = ?
         UNION ALL SELECT ts, 'revenue', type || ' ' || COALESCE(product_id, ''), CAST(price_usd AS TEXT), NULL FROM revenue_events WHERE app_id = ? AND user_key = ?
         UNION ALL SELECT created_at, 'feedback', kind || ': ' || substr(message, 1, 120), id, session_id FROM feedback WHERE app_id = ? AND user_key = ?
       ) ORDER BY ts DESC LIMIT 300`,
      appId,
      userKey,
      appId,
      userKey,
      appId,
      userKey,
      appId,
      userKey,
    );
    const ltv = get("SELECT SUM(price_usd) n FROM revenue_events WHERE app_id = ? AND user_key = ?", appId, userKey);
    return {
      userKey,
      traits: parse(profile.traits) ?? {},
      summary: { ...s, ltv: round(Number(ltv.n ?? 0)) },
      subscriptions: subscriptions(appId, true).filter((x) => x.userKey === userKey),
      timeline,
    };
  };

  return {
    overview,
    usage,
    sessionSummary,
    eventCount,
    newIssues,
    netRevenue,
    topEvents,
    eventDetail,
    funnel,
    retention,
    issues,
    issueDetail,
    payerAlerts,
    performance,
    traces,
    trace,
    revenue,
    portfolio,
    userTimeline,
  };
};
