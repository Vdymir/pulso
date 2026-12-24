import { DateTime } from "effect";
import { type DB, parse } from "./db.ts";
import { nowMillis, DAY, percentile } from "./util.ts";

/** Consultas del dashboard. Días en UTC. */

/** A SQLite result row. Columns are read by name and checked by the queries that select them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- node:sqlite returns untyped rows
export type Row = Record<string, any>;
type Range = { from: number; to: number; days: number };

export const rangeOf = (days: number, now = nowMillis()): Range => {
  const d = Math.min(Math.max(Math.round(days) || 30, 1), 365);
  const today = Math.floor(now / DAY) * DAY;
  return { from: today - (d - 1) * DAY, to: now, days: d };
};

const isoDay = (dayNumber: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(dayNumber * DAY));

/** Rellena con ceros los días sin datos. */
const fillDays = <E extends Row>(range: Range, rows: Row[], empty: () => E): (E & { day: string })[] => {
  const byDay = new Map(rows.map((r) => [Number(r.day), r]));
  const out: (E & { day: string })[] = [];
  for (let d = range.from / DAY; d <= Math.floor(range.to / DAY); d++) {
    const { day: _d, ...rest } = byDay.get(d) ?? empty();
    out.push({ ...(rest as E), day: isoDay(d) });
  }
  return out;
};

const round = (n: number | null, digits = 2) => (n === null || !Number.isFinite(n) ? null : Number(n.toFixed(digits)));
const ratio = (part: number, total: number) => (total > 0 ? round(part / total, 4) : null);

import { symbolicate } from "./maps.ts";
import { createExplore } from "./explore.ts";

export const createMetrics = (db: DB) => {
  const explore = createExplore(db);
  const all = (sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as Row[];
  const get = (sql: string, ...params: (string | number | null)[]) => (db.prepare(sql).get(...params) ?? {}) as Row;

  // ───────── Uso ─────────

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

  /** Cohortes semanales: % de usuarios de cada cohorte activos N semanas después (una pasada, O(sesiones)). */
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

  // ───────── Errores ─────────

  /** SQL condition on an `errors` row: its user has made a production purchase at any time (a historical buyer). */
  const boughtEver = (e: string) =>
    `EXISTS (SELECT 1 FROM revenue_events b WHERE b.app_id = ${e}.app_id AND b.user_key = ${e}.user_key AND b.price_usd > 0
       AND coalesce(b.environment, 'PRODUCTION') = 'PRODUCTION')`;
  /**
   * SQL condition on an `errors` row: when it happened, its user was inside a paid production subscription period
   * (purchase or renewal whose expiration is later than the error) that had not been refunded before the error.
   * Trials and one-time purchases do not count.
   */
  const subscribedAtError = (e: string) =>
    `EXISTS (SELECT 1 FROM revenue_events s WHERE s.app_id = ${e}.app_id AND s.user_key = ${e}.user_key
       AND coalesce(s.environment, 'PRODUCTION') = 'PRODUCTION' AND s.price_usd > 0 AND s.type <> 'NON_RENEWING_PURCHASE'
       AND coalesce(s.purchased_at, s.ts) <= ${e}.ts AND s.expiration_at > ${e}.ts
       AND NOT EXISTS (SELECT 1 FROM revenue_events f WHERE f.app_id = s.app_id AND f.user_key = s.user_key
         AND f.product_id IS s.product_id AND f.price_usd < 0 AND f.ts BETWEEN coalesce(s.purchased_at, s.ts) AND ${e}.ts))`;

  /**
   * Open issues that reached paying users in the period. `buyers` (also returned as `users`, its previous name) counts
   * affected users with any production purchase; `activeSubscribers` only those whose paid subscription covered the
   * error. Coverage: errors without a user ID cannot be matched to purchases.
   */
  const payerAlerts = (appId: string, r: Range) =>
    all(
      `SELECT i.id, i.type, COUNT(*) events, COUNT(e.user_key) identified_events, COUNT(DISTINCT e.user_key) affected_users,
              COUNT(DISTINCT CASE WHEN ${boughtEver("e")} THEN e.user_key END) buyers,
              COUNT(DISTINCT CASE WHEN ${subscribedAtError("e")} THEN e.user_key END) active_subscribers
       FROM errors e JOIN issues i ON e.issue_id = i.id
       WHERE e.app_id = ? AND e.ts BETWEEN ? AND ? AND i.status IN ('open', 'regressed')
       GROUP BY i.id HAVING buyers > 0 ORDER BY active_subscribers DESC, buyers DESC LIMIT 5`,
      appId,
      r.from,
      r.to,
    ).map((x) => ({
      id: x.id as string,
      type: x.type as string,
      users: Number(x.buyers),
      buyers: Number(x.buyers),
      activeSubscribers: Number(x.active_subscribers),
      affectedUsers: Number(x.affected_users),
      events: Number(x.events),
      identifiedEvents: Number(x.identified_events),
      identifiedShare: ratio(Number(x.identified_events), Number(x.events)),
    }));

  const issues = (appId: string, r: Range, status?: string) =>
    all(
      `SELECT i.id, i.type, i.message, i.culprit, i.status, i.first_seen, i.last_seen, i.count total, i.fatal_count,
              i.first_release, i.last_release,
              COUNT(e.id) events, COUNT(DISTINCT e.user_key) users, SUM(e.fatal) fatal
       FROM issues i JOIN errors e ON e.issue_id = i.id AND e.ts BETWEEN ? AND ?
       WHERE i.app_id = ? ${status ? "AND i.status = ?" : ""}
       GROUP BY i.id ORDER BY fatal DESC, users DESC, events DESC LIMIT 100`,
      ...([r.from, r.to, appId, ...(status ? [status] : [])] as (string | number)[]),
    );

  /**
   * Issues first seen in [from, to]: how many, and the ones that reached most users in it (`users` as in
   * `issues`).
   */
  const newIssues = (appId: string, from: number, to: number, limit: number) => {
    const rows = all(
      `SELECT i.type, i.message, COUNT(e.id) events, COUNT(DISTINCT e.user_key) users, COUNT(*) OVER () total
       FROM issues i LEFT JOIN errors e ON e.issue_id = i.id AND e.ts BETWEEN ? AND ?
       WHERE i.app_id = ? AND i.first_seen BETWEEN ? AND ?
       GROUP BY i.id ORDER BY users DESC, events DESC, i.first_seen LIMIT ?`,
      from,
      to,
      appId,
      from,
      to,
      limit,
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      top: rows.map((x) => ({ type: String(x.type), message: String(x.message), users: Number(x.users) })),
    };
  };

  const issueDetail = (appId: string, issueId: string, r: Range) => {
    const issue = get("SELECT * FROM issues WHERE app_id = ? AND id = ?", appId, issueId);
    if (!issue.id) return null;
    const latest = get("SELECT * FROM errors WHERE issue_id = ? ORDER BY ts DESC LIMIT 1", issueId);
    const daily = all(
      `SELECT ts / ${DAY} day, COUNT(*) events, COUNT(DISTINCT user_key) users FROM errors
       WHERE issue_id = ? AND ts BETWEEN ? AND ? GROUP BY day`,
      issueId,
      r.from,
      r.to,
    );
    const by = (col: string) =>
      all(
        `SELECT COALESCE(${col}, 'unknown') value, COUNT(*) events FROM errors WHERE issue_id = ? GROUP BY value ORDER BY events DESC LIMIT 10`,
        issueId,
      );
    const payers = get(
      `SELECT COUNT(DISTINCT e.user_key) n FROM errors e
       WHERE e.issue_id = ? AND e.user_key IN (SELECT user_key FROM revenue_events WHERE app_id = ? AND price_usd > 0)`,
      issueId,
      appId,
    );
    const subscribers = get(
      `SELECT COUNT(DISTINCT CASE WHEN ${subscribedAtError("e")} THEN e.user_key END) n, COUNT(*) events,
              COUNT(e.user_key) identified
       FROM errors e WHERE e.issue_id = ?`,
      issueId,
    );
    return {
      issue,
      latest: latest.id
        ? {
            ...latest,
            stack: symbolicate(db, appId, latest),
            rawStack: latest.stack,
            tags: parse(latest.tags),
            extra: parse(latest.extra),
            breadcrumbs: parse(latest.breadcrumbs),
            device: parse(latest.device),
          }
        : null,
      daily: fillDays(r, daily, () => ({ events: 0, users: 0 })),
      releases: all(
        `SELECT app_version version, json_extract(tags,'$.updateId') ota,
        min(ts) firstSeen, max(ts) lastSeen, count(*) events, count(distinct user_key) users
        FROM errors WHERE issue_id=? AND ts BETWEEN ? AND ? GROUP BY version,ota ORDER BY lastSeen DESC LIMIT 30`,
        issueId,
        r.from,
        r.to,
      ),
      versions: by("app_version"),
      platforms: by("platform"),
      users: Number(get("SELECT COUNT(DISTINCT user_key) n FROM errors WHERE issue_id = ?", issueId).n ?? 0),
      payingUsers: Number(payers.n ?? 0),
      activeSubscribers: Number(subscribers.n ?? 0),
      identifiedShare: ratio(Number(subscribers.identified ?? 0), Number(subscribers.events ?? 0)),
    };
  };

  // ───────── Rendimiento ─────────

  const performance = (appId: string, r: Range) => {
    const names = all(
      `SELECT name, unit, COUNT(*) count FROM perf WHERE app_id = ? AND ts BETWEEN ? AND ? GROUP BY name, unit ORDER BY count DESC LIMIT 50`,
      appId,
      r.from,
      r.to,
    );
    const metrics = names.map((m) => {
      const values = all(
        "SELECT value FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 20000",
        appId,
        m.name,
        r.from,
        r.to,
      )
        .map((x) => Number(x.value))
        .sort((a, b) => a - b);
      return {
        name: m.name,
        unit: m.unit,
        count: m.count,
        p50: percentile(values, 0.5),
        p75: percentile(values, 0.75),
        p95: percentile(values, 0.95),
      };
    });
    const dailyP75 = (name: string) => {
      const rows = all(
        `SELECT ts / ${DAY} day, value FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY day, value`,
        appId,
        name,
        r.from,
        r.to,
      );
      const byDay = new Map<number, number[]>();
      for (const row of rows) {
        const values = byDay.get(Number(row.day));
        if (values) values.push(Number(row.value));
        else byDay.set(Number(row.day), [Number(row.value)]);
      }
      return fillDays(
        r,
        [...byDay.entries()].map(([day, v]) => ({ day, p75: percentile(v, 0.75) })),
        () => ({ p75: null as number | null }),
      );
    };
    const httpRows = all(
      `SELECT json_extract(attrs, '$.method') method, json_extract(attrs, '$.host') host, json_extract(attrs, '$.path') path,
              json_extract(attrs, '$.status') status, value
       FROM perf WHERE app_id = ? AND name = 'http.request' AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 50000`,
      appId,
      r.from,
      r.to,
    );
    const routes = new Map<string, { method: string; host: string; path: string; values: number[]; failures: number }>();
    for (const row of httpRows) {
      const key = `${row.method} ${row.host}${row.path}`;
      const route = routes.get(key) ?? {
        method: String(row.method),
        host: String(row.host ?? ""),
        path: String(row.path),
        values: [] as number[],
        failures: 0,
      };
      route.values.push(Number(row.value));
      if (Number(row.status) === 0 || Number(row.status) >= 500) route.failures++;
      routes.set(key, route);
    }
    const http = [...routes.values()]
      .map((x) => {
        const v = x.values.sort((a, b) => a - b);
        return {
          method: x.method,
          host: x.host,
          path: x.path,
          count: v.length,
          p50: percentile(v, 0.5),
          p95: percentile(v, 0.95),
          errorRate: ratio(x.failures, v.length),
        };
      })
      .sort((a, b) => (b.p95 ?? 0) * b.count - (a.p95 ?? 0) * a.count)
      .slice(0, 25);
    const trends = Object.fromEntries(
      ["app.start", "web.lcp", "web.inp"].filter((n) => metrics.some((m) => m.name === n)).map((n) => [n, dailyP75(n)]),
    );
    /** Percentiles of one metric grouped by one attribute, for per-screen and per-startup-type tables. */
    const groupedBy = (name: string, attr: string, limit: number) => {
      const rows = all(
        `SELECT json_extract(attrs, '$.${attr}') label, value FROM perf
         WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 50000`,
        appId,
        name,
        r.from,
        r.to,
      );
      const groups = new Map<string, number[]>();
      for (const row of rows) {
        const label = row.label === null || row.label === undefined ? "" : String(row.label);
        const values = groups.get(label);
        if (values) values.push(Number(row.value));
        else groups.set(label, [Number(row.value)]);
      }
      return [...groups.entries()]
        .map(([label, values]) => {
          const v = values.sort((a, b) => a - b);
          return { label, count: v.length, p50: percentile(v, 0.5), p75: percentile(v, 0.75), p95: percentile(v, 0.95) };
        })
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, limit);
    };
    const screens = groupedBy("screen.load", "screen", 25).map(({ label, ...rest }) => ({ screen: label, ...rest }));
    const startup = groupedBy("app.start", "type", 5).map(({ label, ...rest }) => ({ type: label || "unknown", ...rest }));
    return { metrics, http, trends, screens, startup };
  };

  // ───────── Traces ─────────

  /** Most recent traces in the range, slowest first when `slow` is set. Spans start at `ts - value`. */
  const traces = (appId: string, r: Range, opts: { name?: string | undefined; slow?: boolean } = {}) => {
    const rows = all(
      `SELECT trace_id, MIN(ts - value) start, MAX(ts) end, COUNT(*) spans,
              SUM(CASE WHEN status = 'error' OR (name = 'http.request' AND (json_extract(attrs, '$.status') = 0
                OR json_extract(attrs, '$.status') >= 500)) THEN 1 ELSE 0 END) errors,
              MAX(platform) platform, MAX(app_version) app_version,
              (SELECT p.name FROM perf p WHERE p.app_id = perf.app_id AND p.trace_id = perf.trace_id
                ORDER BY p.parent_span_id IS NOT NULL, p.ts - p.value LIMIT 1) root
       FROM perf WHERE app_id = ? AND trace_id IS NOT NULL AND ts BETWEEN ? AND ?
       GROUP BY trace_id ${opts.name ? "HAVING root = ?" : ""}
       ORDER BY ${opts.slow ? "end - start DESC" : "end DESC"} LIMIT 50`,
      appId,
      r.from,
      r.to,
      ...(opts.name ? [opts.name] : []),
    );
    return {
      traces: rows.map((t) => ({
        traceId: String(t.trace_id),
        name: String(t.root),
        startedAt: Math.round(Number(t.start)),
        durationMs: Math.round((Number(t.end) - Number(t.start)) * 1000) / 1000,
        spans: Number(t.spans),
        errors: Number(t.errors ?? 0),
        platform: t.platform ?? null,
        appVersion: t.app_version ?? null,
      })),
    };
  };

  /** Every span of one trace with its offset from the trace start, or null when the trace is unknown. */
  const trace = (appId: string, traceId: string) => {
    const rows = all(
      `SELECT span_id, parent_span_id, name, ts, value, status, attrs, platform, app_version, session_id
       FROM perf WHERE app_id = ? AND trace_id = ? ORDER BY ts - value, ts LIMIT 1000`,
      appId,
      traceId,
    );
    if (rows.length === 0) return null;
    const start = Math.min(...rows.map((s) => Number(s.ts) - Number(s.value)));
    const end = Math.max(...rows.map((s) => Number(s.ts)));
    return {
      traceId,
      startedAt: Math.round(start),
      durationMs: Math.round((end - start) * 1000) / 1000,
      spans: rows.map((s) => ({
        spanId: String(s.span_id),
        parentSpanId: s.parent_span_id ?? null,
        name: String(s.name),
        offsetMs: Math.round((Number(s.ts) - Number(s.value) - start) * 1000) / 1000,
        durationMs: Number(s.value),
        status: s.status ?? null,
        attrs: parse<Record<string, string | number | boolean>>(s.attrs) ?? {},
        platform: s.platform ?? null,
        appVersion: s.app_version ?? null,
        sessionId: s.session_id ?? null,
      })),
    };
  };

  // ───────── Ingresos (RevenueCat) ─────────

  const PERIODS = [7, 30, 91, 182, 365];
  const nearestPeriod = (days: number) =>
    PERIODS.reduce((best, p) => (Math.abs(p - days) < Math.abs(best - days) ? p : best), 30);
  const DEFAULT_COMMISSION = 0.15;

  const subscriptions = (appId: string, includeSandbox: boolean, now = nowMillis()) => {
    const rows = all(
      `SELECT type, app_user_id, user_key, product_id, period_type, store, price_usd, ts, purchased_at, expiration_at, original_transaction_id
       FROM revenue_events WHERE app_id = ? ${includeSandbox ? "" : "AND (environment IS NULL OR environment = 'PRODUCTION')"} ORDER BY ts`,
      appId,
    );
    type Sub = {
      key: string;
      userKey: string | null;
      productId: string | null;
      store: string | null;
      status: string;
      periodType: string | null;
      expiresAt: number | null;
      willRenew: boolean;
      billingIssue: boolean;
      lastPrice: number | null;
      periodDays: number | null;
    };
    const subs = new Map<string, Sub>();
    for (const e of rows) {
      if (e.type === "NON_RENEWING_PURCHASE" || !e.product_id) continue;
      const key = e.original_transaction_id ?? `${e.app_user_id}|${e.product_id}`;
      const sub: Sub = subs.get(key) ?? {
        key,
        userKey: e.user_key,
        productId: e.product_id,
        store: e.store,
        status: "active",
        periodType: e.period_type,
        expiresAt: null,
        willRenew: true,
        billingIssue: false,
        lastPrice: null,
        periodDays: null,
      };
      sub.userKey = e.user_key ?? sub.userKey;
      // Cada evento trae la expiración vigente (un reembolso la adelanta): manda la del más reciente.
      if (e.expiration_at) sub.expiresAt = e.expiration_at;
      switch (e.type) {
        case "INITIAL_PURCHASE":
        case "RENEWAL":
        case "PRODUCT_CHANGE":
        case "UNCANCELLATION":
        case "SUBSCRIPTION_EXTENDED":
          sub.willRenew = true;
          sub.billingIssue = false;
          if (e.period_type) sub.periodType = e.period_type;
          if (e.product_id) sub.productId = e.product_id;
          break;
        case "CANCELLATION":
          sub.willRenew = false;
          break;
        case "BILLING_ISSUE":
          sub.billingIssue = true;
          break;
        case "EXPIRATION":
          sub.expiresAt = Math.min(sub.expiresAt ?? e.ts, e.ts);
          sub.willRenew = false;
          break;
      }
      if (e.price_usd > 0 && e.purchased_at && e.expiration_at) {
        sub.lastPrice = e.price_usd;
        sub.periodDays = nearestPeriod((e.expiration_at - e.purchased_at) / DAY);
      }
      subs.set(key, sub);
    }
    for (const sub of subs.values()) {
      const live = sub.expiresAt !== null && sub.expiresAt > now;
      sub.status = !live ? "expired" : sub.periodType === "TRIAL" ? "trial" : sub.billingIssue ? "billing_issue" : "active";
    }
    return [...subs.values()];
  };

  const revenue = (appId: string, r: Range, includeSandbox = false) => {
    const env = includeSandbox ? "" : "AND (environment IS NULL OR environment = 'PRODUCTION')";
    const inRange = all(
      `SELECT type, user_key, product_id, period_type, store, country, price_usd, tax_pct, commission_pct, is_trial_conversion, ts
       FROM revenue_events WHERE app_id = ? AND ts BETWEEN ? AND ? ${env}`,
      appId,
      r.from,
      r.to,
    );
    let gross = 0;
    let refunds = 0;
    let proceeds = 0;
    const payers = new Set<string>();
    let trialsStarted = 0;
    let trialConversions = 0;
    let newPaid = 0;
    let churned = 0;
    const byProduct = new Map<string, { product: string; revenue: number; transactions: number }>();
    const byStore = new Map<string, number>();
    const byCountry = new Map<string, number>();
    const byDay = new Map<number, { revenue: number; refunds: number }>();
    for (const e of inRange) {
      const price = Number(e.price_usd ?? 0);
      const day = Math.floor(e.ts / DAY);
      const d = byDay.get(day) ?? { revenue: 0, refunds: 0 };
      if (price > 0) {
        gross += price;
        proceeds += price * (1 - (e.tax_pct ?? 0) - (e.commission_pct ?? DEFAULT_COMMISSION));
        if (e.user_key) payers.add(e.user_key);
        d.revenue += price;
        const p = byProduct.get(e.product_id ?? "?") ?? { product: e.product_id ?? "?", revenue: 0, transactions: 0 };
        p.revenue += price;
        p.transactions++;
        byProduct.set(p.product, p);
        byStore.set(e.store ?? "?", (byStore.get(e.store ?? "?") ?? 0) + price);
        byCountry.set(e.country ?? "?", (byCountry.get(e.country ?? "?") ?? 0) + price);
      } else if (price < 0) {
        refunds += price;
        proceeds += price * (1 - (e.tax_pct ?? 0) - (e.commission_pct ?? DEFAULT_COMMISSION));
        d.refunds += price;
      }
      byDay.set(day, d);
      if (e.type === "INITIAL_PURCHASE" && e.period_type === "TRIAL") trialsStarted++;
      // A new paid subscription is a direct purchase or a trial's first paid period.
      if (e.type === "INITIAL_PURCHASE" && e.period_type !== "TRIAL") newPaid++;
      if (e.type === "RENEWAL" && e.is_trial_conversion === 1) {
        trialConversions++;
        newPaid++;
      }
      if (e.type === "EXPIRATION" && e.period_type !== "TRIAL") churned++;
    }

    const subs = subscriptions(appId, includeSandbox);
    const active = subs.filter((s) => s.status === "active" || s.status === "billing_issue");
    const mrr = active.reduce((sum, s) => sum + (s.lastPrice && s.periodDays ? (s.lastPrice * 30.4375) / s.periodDays : 0), 0);
    const activeUsers = Number(
      get("SELECT COUNT(DISTINCT user_key) n FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ?", appId, r.from, r.to)
        .n ?? 0,
    );
    const net = gross + refunds;

    // Usage of each buyer in the period: whether they appear in this app's sessions, and their latest platform.
    // Looked up once per user, because large apps have many purchases per user.
    const payerList = [...payers];
    const hasSession = db.prepare("SELECT 1 FROM sessions WHERE app_id = ? AND user_key = ? LIMIT 1");
    const platformOf = db.prepare(
      "SELECT platform FROM sessions WHERE app_id = ? AND user_key = ? AND platform IS NOT NULL ORDER BY last_seen DESC LIMIT 1",
    );
    const usageOf = new Map<string, { linked: boolean; platform: string | null }>();
    const usageOfBuyer = (userKey: string) => {
      let found = usageOf.get(userKey);
      if (!found) {
        const linked = hasSession.get(appId, userKey) !== undefined;
        const latest = linked ? (platformOf.get(appId, userKey) as Row | undefined) : undefined;
        found = { linked, platform: latest?.platform ?? null };
        usageOf.set(userKey, found);
      }
      return found;
    };
    const byPlatform = new Map<string, number>();
    // Coverage: production revenue rows in the period whose buyer also appears in this app's sessions. RevenueCat
    // anonymous IDs and users who never opened an instrumented build cannot be joined with usage.
    let linkedRevenueEvents = 0;
    for (const e of inRange) {
      const buyer = e.user_key === null ? null : usageOfBuyer(e.user_key);
      if (buyer?.linked) linkedRevenueEvents++;
      if (!(e.price_usd > 0)) continue;
      const platform = buyer?.platform ?? "No usage data";
      byPlatform.set(platform, (byPlatform.get(platform) ?? 0) + e.price_usd);
    }
    // Compared here and not in SQL, where the query would carry one parameter per active subscriber.
    const activeKeys = new Set(active.map((s) => s.userKey).filter((k) => !!k));
    const crashedPayers = activeKeys.size
      ? all(
          `SELECT DISTINCT user_key FROM sessions WHERE app_id = ? AND crashed = 1 AND started_at BETWEEN ? AND ?`,
          appId,
          r.from,
          r.to,
        ).filter((x) => activeKeys.has(x.user_key)).length
      : 0;
    const atRiskMrr = active
      .filter((s) => s.billingIssue || !s.willRenew)
      .reduce((sum, s) => sum + (s.lastPrice && s.periodDays ? (s.lastPrice * 30.4375) / s.periodDays : 0), 0);

    const sortDesc = (m: Map<string, number>) =>
      [...m.entries()]
        .map(([key, value]) => ({ key, revenue: round(value) }))
        .sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));

    return {
      kpis: {
        grossRevenue: round(gross),
        refunds: round(refunds),
        netRevenue: round(net),
        proceeds: round(proceeds),
        mrr: round(mrr),
        arr: round(mrr * 12),
        activeSubscriptions: active.length,
        activeTrials: subs.filter((s) => s.status === "trial").length,
        billingIssues: subs.filter((s) => s.status === "billing_issue").length,
        cancelledButActive: active.filter((s) => !s.willRenew).length,
        atRiskMrr: round(atRiskMrr),
        newPaidSubscriptions: newPaid,
        trialsStarted,
        trialConversions,
        churned,
        payingUsers: payers.size,
        arpu: activeUsers > 0 ? round(net / activeUsers, 3) : null,
        arppu: payers.size > 0 ? round(net / payers.size) : null,
        payerConversion: ratio(payerList.filter((k) => !k.startsWith("$RCAnonymousID")).length, activeUsers),
        payersWithCrashes: crashedPayers,
      },
      daily: fillDays(
        r,
        [...byDay.entries()].map(([day, v]) => ({ day, revenue: round(v.revenue), refunds: round(v.refunds) })),
        () => ({ revenue: 0, refunds: 0 }),
      ),
      byProduct: [...byProduct.values()]
        .map((p) => ({ ...p, revenue: round(p.revenue) }))
        .sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0)),
      byStore: sortDesc(byStore),
      byCountry: sortDesc(byCountry).slice(0, 15),
      byPlatform: sortDesc(byPlatform),
      coverage: {
        revenueEvents: inRange.length,
        linkedRevenueEvents,
      },
      recent: all(
        `SELECT id, type, app_user_id, user_key, product_id, period_type, store, environment, price_usd, currency, price_local, country, cancel_reason, ts
         FROM revenue_events WHERE app_id = ? ${env} ORDER BY ts DESC LIMIT 50`,
        appId,
      ),
    };
  };

  /** Net production revenue (purchases minus refunds) in [from, to], as `revenue` reports it in `netRevenue`. */
  const netRevenue = (appId: string, from: number, to: number) =>
    round(
      Number(
        get(
          "SELECT TOTAL(price_usd) n FROM revenue_events WHERE app_id = ? AND ts BETWEEN ? AND ? AND (environment IS NULL OR environment = 'PRODUCTION')",
          appId,
          from,
          to,
        ).n,
      ),
    ) ?? 0;

  // ───────── Vista de una app y del portafolio ─────────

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
    const apps = all("SELECT id, name, created_at FROM apps ORDER BY created_at").filter(
      (a) => appIds === null || appIds.includes(a.id as string),
    );
    const rows = apps.map((a) => {
      const u = usage(a.id, r);
      const rev = revenue(a.id, r);
      return {
        id: a.id,
        name: a.name,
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
    const sum = (k: "netRevenue" | "mrr" | "activeUsers" | "activeSubscriptions") =>
      round(rows.reduce((s, x) => s + Number(x[k] ?? 0), 0));
    return {
      totals: {
        netRevenue: sum("netRevenue"),
        mrr: sum("mrr"),
        activeUsers: sum("activeUsers"),
        activeSubscriptions: sum("activeSubscriptions"),
      },
      apps: rows,
    };
  };

  /** Línea de tiempo de un usuario: eventos, errores y compras (soporte y depuración). */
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
