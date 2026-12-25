import type { DB } from "./db.ts";
import type { RuleRow } from "./alert-rules.ts";

/** Reads the metrics that rules watch. */
export const createMetricValues = (db: DB) => {
  const appCreatedAt = db.prepare("SELECT created_at FROM apps WHERE id = ?");
  // Metric values over (from, to], with the meaning metrics.ts and reports.ts give them. Each is a range scan on
  // an (app_id, time) index; `+kind` keeps SQLite from picking the (app_id, kind, name, ts) one, which would read
  // the app's whole history when no name narrows it.
  const production = "(environment IS NULL OR environment = 'PRODUCTION')";
  const range = (select: string, table: string, ts: string, extra = "") =>
    db.prepare(`SELECT ${select} v FROM ${table} WHERE app_id = ? AND ${ts} > ? AND ${ts} <= ?${extra}`);
  const values = {
    events: range("COUNT(*)", "events", "ts", " AND +kind IN ('track', 'screen')"),
    namedEvents: range("COUNT(*)", "events", "ts", " AND kind = 'track' AND name = ?"),
    sessions: range("COUNT(*)", "sessions", "started_at"),
    active_users: range("COUNT(DISTINCT user_key)", "sessions", "started_at"),
    errors: range("COUNT(*)", "errors", "ts"),
    revenue: range("TOTAL(price_usd)", "revenue_events", "ts", ` AND ${production}`),
  };
  /** Oldest data of an app: its telemetry, or its production revenue for revenue rules. */
  const oldest = {
    telemetry: ["sessions.started_at", "events.ts", "errors.ts"].map((source) => {
      const [table, column] = source.split(".");
      return db.prepare(`SELECT MIN(${column}) v FROM ${table} WHERE app_id = ?`);
    }),
    revenue: [db.prepare(`SELECT MIN(ts) v FROM revenue_events WHERE app_id = ? AND ${production}`)],
  };

  const metricValue = (rule: RuleRow, from: number, to: number) => {
    const metric = rule.metric ?? "events";
    const row =
      metric === "events" && rule.event_name !== null
        ? values.namedEvents.get(rule.app_id, from, to, rule.event_name)
        : values[metric].get(rule.app_id, from, to);
    return Math.round(Number((row as { v: number }).v) * 100) / 100;
  };

  /**
   * Whether the app was already sending data at `since`. Without this, a new app reads as a drop to nothing.
   * Offline queues can carry timestamps older than the app, so its creation time bounds the answer.
   */
  const sendingSince = (rule: RuleRow, since: number) => {
    const created = (appCreatedAt.get(rule.app_id) as { created_at: number } | undefined)?.created_at;
    if (created === undefined || created > since) return false;
    return oldest[rule.metric === "revenue" ? "revenue" : "telemetry"].some((statement) => {
      const first = (statement.get(rule.app_id) as { v: number | null }).v;
      return first !== null && first <= since;
    });
  };

  return { metricValue, sendingSince };
};
