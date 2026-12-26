import type { DB } from "./db.ts";

/** Apps that hide errors have no incidents. Apply the access list before grouping or paging so even page counts stay scoped. */
export function incidents(
  db: DB,
  allowed: readonly string[] | null,
  range: { from: number; to: number },
  filter: string,
  page: number,
) {
  if (allowed?.length === 0) return { rows: [], more: false };
  const rows = db
    .prepare(
      `
    SELECT a.id appId, a.name appName, i.id, i.type, i.status,
      count(*) events, sum(e.fatal) fatal, count(distinct e.user_key) users, max(e.ts) lastSeen
    FROM apps a JOIN errors e ON e.app_id=a.id
    JOIN issues i ON i.id=e.issue_id AND i.app_id=a.id
    WHERE e.ts BETWEEN ? AND ? AND i.status IN ('open','regressed')
      AND (a.modules IS NULL OR EXISTS (SELECT 1 FROM json_each(a.modules) WHERE value='errors'))
      AND (? IS NULL OR a.id IN (SELECT value FROM json_each(?)))
      AND (? != 'regressed' OR i.status='regressed')
    GROUP BY a.id, i.id
    HAVING ? != 'fatal' OR sum(e.fatal)>0
    ORDER BY (i.status='regressed') DESC, fatal DESC, users DESC, lastSeen DESC, i.id
    LIMIT 11 OFFSET ?
  `,
    )
    .all(range.from, range.to, allowed === null ? null : 1, JSON.stringify(allowed), filter, filter, page * 10);
  return { rows: rows.slice(0, 10), more: rows.length > 10 };
}
