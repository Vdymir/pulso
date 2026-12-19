import type { DB } from "./db.ts";

export function experiment(db: DB, app: string, key: string, goal: string, range: { from: number; to: number }) {
  const rows = db
    .prepare(
      `WITH exposures AS (
    SELECT user_key,ts,json_extract(props,'$.variant') variant,
      row_number() OVER (PARTITION BY user_key ORDER BY ts, rowid) position
    FROM events WHERE app_id=? AND kind='track' AND name='experiment_exposure'
    AND user_key IS NOT NULL AND json_extract(props,'$.experiment')=? AND ts<=?
  ), cohort AS (SELECT * FROM exposures WHERE position=1 AND ts>=? AND variant IS NOT NULL),
  conversions AS (
    SELECT DISTINCT c.user_key FROM cohort c JOIN events e ON e.user_key=c.user_key
    WHERE e.app_id=? AND e.kind='track' AND e.name=? AND e.ts BETWEEN c.ts AND ?
  ), purchases AS (
    SELECT c.user_key,sum(r.price_usd) net FROM cohort c JOIN revenue_events r ON r.user_key=c.user_key
    WHERE r.app_id=? AND coalesce(r.environment,'PRODUCTION')='PRODUCTION' AND r.ts BETWEEN c.ts AND ?
    GROUP BY c.user_key
  )
  SELECT c.variant,count(*) users,count(g.user_key) converted,coalesce(sum(p.net),0) revenue
  FROM cohort c LEFT JOIN conversions g USING(user_key) LEFT JOIN purchases p USING(user_key)
  GROUP BY c.variant ORDER BY c.variant`,
    )
    .all(app, key, range.to, range.from, app, goal, range.to, app, range.to);
  return rows.map((row) => {
    const n = Number(row.users),
      rate = Number(row.converted) / n,
      z = 1.96;
    const d = 1 + (z * z) / n,
      center = (rate + (z * z) / (2 * n)) / d;
    const radius = (z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / d;
    return { ...row, rate, low: Math.max(0, center - radius), high: Math.min(1, center + radius), arpu: Number(row.revenue) / n };
  });
}
