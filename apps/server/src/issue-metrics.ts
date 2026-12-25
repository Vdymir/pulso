import { type DB, parse } from "./db.ts";
import { symbolicate } from "./maps.ts";
import { fillDays, ratio, reader, type Range } from "./metrics-base.ts";
import { DAY } from "./util.ts";

/** Issues, their events and the paying users they reach. */
export const createIssueMetrics = (db: DB) => {
  const { all, get } = reader(db);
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

  return { payerAlerts, issues, newIssues, issueDetail };
};
