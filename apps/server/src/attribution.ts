import type { DB } from "./db.ts";

/**
 * Campaign attribution.
 *
 * SDKs report where an app open came from with a reserved `campaign_open` track event whose props hold only the
 * fields below (the `utm_*` query parameters without their prefix). Ingest keeps those fields and drops every other
 * prop, so a raw URL, referrer or click ID is never stored. Attribution is read from the events and sessions tables,
 * which means identity merges, erasure, export and retention already apply to it.
 *
 * - Session attribution: the first campaign of each session.
 * - First-user attribution: the campaign of each user's first session. A first session without a campaign is
 *   unattributed, even if the user arrives through a campaign later.
 */
export const CAMPAIGN_EVENT = "campaign_open";
export const CAMPAIGN_FIELDS = ["source", "medium", "campaign", "term", "content"] as const;
export type CampaignField = (typeof CAMPAIGN_FIELDS)[number];
export const CAMPAIGN_VALUE_MAX = 100;
export const ATTRIBUTION_MODELS = ["first_user", "session"] as const;
export type AttributionModel = (typeof ATTRIBUTION_MODELS)[number];
const MAX_ROWS = 100;

/** A campaign value after trimming and truncation, or undefined when it is empty or looks like a URL, query or email. */
export const campaignValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().slice(0, CAMPAIGN_VALUE_MAX).trim();
  if (!clean || /:\/\/|[@?&=]/.test(clean)) return undefined;
  return clean;
};

/** Keeps only the allowed campaign fields. Returns undefined when none of source, medium or campaign is left. */
export const sanitizeCampaign = (
  props: Record<string, unknown> | undefined,
): Partial<Record<CampaignField, string>> | undefined => {
  if (!props) return undefined;
  const out: Partial<Record<CampaignField, string>> = {};
  for (const field of CAMPAIGN_FIELDS) {
    const value = campaignValue(props[field]);
    if (value !== undefined) out[field] = value;
  }
  return (out.source ?? out.medium ?? out.campaign) ? out : undefined;
};

type Range = { from: number; to: number };
export type AttributionQuery = { model: AttributionModel; by: CampaignField; goal?: string | undefined };

/** Counts per campaign value for one attribution model. `value: null` is a campaign without that field. */
export function attribution(db: DB, app: string, range: Range, query: AttributionQuery) {
  const { model, by, goal } = query;
  const path = `$.${by}`;
  const hasCampaign = CAMPAIGN_FIELDS.slice(0, 3)
    .map((f) => `json_extract(props,'$.${f}') IS NOT NULL`)
    .join(" OR ");
  // Entry sessions: every session in the period, or each user's first session when it falls in the period.
  const entries =
    model === "session"
      ? `SELECT id, user_key, started_at FROM sessions WHERE app_id=?1 AND started_at BETWEEN ?2 AND ?3`
      : `SELECT id, user_key, started_at FROM (
           SELECT id, user_key, started_at, row_number() OVER (PARTITION BY user_key ORDER BY started_at, id) position
           FROM sessions WHERE app_id=?1 AND user_key IS NOT NULL
         ) WHERE position=1 AND started_at BETWEEN ?2 AND ?3`;
  // A session converts when the goal happens in it; a new user converts when the goal happens after their first session starts.
  const goals =
    model === "session"
      ? `SELECT DISTINCT session_id k, NULL last FROM events
         WHERE ?5 IS NOT NULL AND app_id=?1 AND kind='track' AND name=?5 AND ts>=?2 AND session_id IS NOT NULL`
      : `SELECT user_key k, MAX(ts) last FROM events
         WHERE ?5 IS NOT NULL AND app_id=?1 AND kind='track' AND name=?5 AND ts>=?2 AND user_key IS NOT NULL GROUP BY user_key`;
  const goalJoin = model === "session" ? "g.k=s.id" : "g.k=s.user_key AND g.last>=s.started_at";
  const rows = db
    .prepare(
      `WITH s AS (${entries}),
       c AS (
         SELECT session_id, json_extract(props,?4) value,
           row_number() OVER (PARTITION BY session_id ORDER BY ts, rowid) position
         FROM events
         WHERE app_id=?1 AND kind='track' AND name='${CAMPAIGN_EVENT}' AND session_id IN (SELECT id FROM s) AND (${hasCampaign})
       ),
       g AS (${goals})
       SELECT c.session_id IS NOT NULL attributed, c.value value, COUNT(*) n, COUNT(g.k) converted
       FROM s LEFT JOIN c ON c.session_id=s.id AND c.position=1 LEFT JOIN g ON ${goalJoin}
       GROUP BY attributed, value`,
    )
    .all(app, range.from, range.to, path, goal ?? null) as {
    attributed: number;
    value: unknown;
    n: number;
    converted: number;
  }[];

  const rate = (part: number, total: number) => (goal && total > 0 ? Number((part / total).toFixed(4)) : null);
  // Values stored before ingest filtered them are cleaned here too, so a report never shows a URL.
  const groups = new Map<string | null, { count: number; converted: number }>();
  const unattributed = { count: 0, converted: 0 };
  for (const r of rows) {
    const target = r.attributed
      ? (() => {
          const key = campaignValue(typeof r.value === "number" ? String(r.value) : r.value) ?? null;
          const group = groups.get(key) ?? { count: 0, converted: 0 };
          groups.set(key, group);
          return group;
        })()
      : unattributed;
    target.count += Number(r.n);
    target.converted += Number(r.converted ?? 0);
  }
  const sorted = [...groups].sort((a, b) => b[1].count - a[1].count || String(a[0]).localeCompare(String(b[0])));
  const attributed = sorted.reduce((sum, [, g]) => sum + g.count, 0);
  return {
    model,
    by,
    goal: goal ?? null,
    total: attributed + unattributed.count,
    attributed,
    rows: sorted.slice(0, MAX_ROWS).map(([value, g]) => ({
      value,
      count: g.count,
      converted: goal ? g.converted : null,
      rate: rate(g.converted, g.count),
    })),
    otherRows: Math.max(0, sorted.length - MAX_ROWS),
    unattributed: {
      count: unattributed.count,
      converted: goal ? unattributed.converted : null,
      rate: rate(unattributed.converted, unattributed.count),
    },
  };
}
