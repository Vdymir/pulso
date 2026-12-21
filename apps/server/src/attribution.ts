import type { DB } from "./db.ts";
import { z } from "zod";
import { wilson } from "./experiment.ts";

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
export type AttributionQuery = {
  model: AttributionModel;
  by: CampaignField;
  goal?: string | undefined;
  windowDays?: number | undefined;
};

/** Rows with fewer attributed users than this are flagged: their interval is too wide to rank campaigns. */
export const MIN_CAMPAIGN_USERS = 30;
/** First-user conversions and revenue count for this many days after the attributed touch, unless a window is given. */
export const FIRST_USER_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

const WINDOW_ERROR = "The conversion window must be a whole number of days from 1 to 365";
const blank = (value: unknown) => (value === "" ? undefined : value);
/** The conversion window in days, shared by both reports. An empty value means the model's default. */
export const windowDaysParam = z.preprocess(
  blank,
  z.coerce.number({ error: WINDOW_ERROR }).int(WINDOW_ERROR).min(1, WINDOW_ERROR).max(365, WINDOW_ERROR).optional(),
);
/** Query string of the conversion report. An empty value means the default. */
export const conversionQuery = z.object({
  model: z.preprocess(
    blank,
    z.enum(ATTRIBUTION_MODELS, { error: "The model must be first_user or session" }).default("first_user"),
  ),
  goal: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.string().max(120, "The goal event name is too long").optional(),
  ),
  windowDays: windowDaysParam,
});
export type ConversionQuery = z.infer<typeof conversionQuery>;

/** The characters JavaScript's String.prototype.trim removes, as a SQL literal, so SQL trims values the way ingest does. */
const WHITESPACE = `'${String.fromCharCode(
  9,
  10,
  11,
  12,
  13,
  32,
  160,
  5760,
  8192,
  8193,
  8194,
  8195,
  8196,
  8197,
  8198,
  8199,
  8200,
  8201,
  8202,
  8232,
  8233,
  8239,
  8287,
  12288,
  65279,
)}'`;
/**
 * SQL for a stored campaign field as `campaignValue` would keep it, or NULL. Text is trimmed, cut to the maximum
 * length and trimmed again, and rejected when empty or when it looks like a URL, query or email; numbers stored by
 * older clients read as text; booleans, objects, arrays and null are no value. Ingest applies the same rule, so this
 * only matters for events stored before it did, and both reports read them the same way.
 */
const cleanSql = (field: CampaignField) => {
  const raw = `CASE WHEN json_type(props,'$.${field}') IN ('text','integer','real') THEN CAST(json_extract(props,'$.${field}') AS TEXT) END`;
  const allowed = ["://", "@", "?", "&", "="].map((s) => `instr(v,'${s}')=0`).join(" AND ");
  // The subquery computes the trimmed value once instead of once per check.
  return `(SELECT CASE WHEN v<>'' AND ${allowed} THEN v END
    FROM (SELECT trim(substr(trim(${raw},${WHITESPACE}),1,${CAMPAIGN_VALUE_MAX}),${WHITESPACE}) v))`;
};

/**
 * Correlated subquery that selects `columns` from the first `campaign_open` (by ts, then rowid) of the session `s.id`
 * of the app `?1` whose source, medium or campaign has a value ingest would keep, or NULL when the session has none.
 * Opens without such a value are skipped, as ingest would have dropped them. The unary + keeps the planner on
 * events_app_session, which reads one session in time order, instead of scanning every campaign_open of the app for
 * each session.
 */
const firstCampaign = (columns: string) => {
  const hasCampaign = CAMPAIGN_FIELDS.slice(0, 3)
    .map((f) => `${cleanSql(f)} IS NOT NULL`)
    .join(" OR ");
  return `(
    SELECT ${columns} FROM events
    WHERE app_id=?1 AND session_id=s.id AND +kind='track' AND +name='${CAMPAIGN_EVENT}' AND (${hasCampaign})
    ORDER BY ts, rowid LIMIT 1
  )`;
};

/**
 * The entries of one attribution model and the ones that converted, as CTEs shared by both reports. Parameters: ?1 app,
 * ?2 and ?3 the period, ?4 the goal event (or NULL), ?5 the window in milliseconds (or NULL for the same session).
 *
 * - `x`: one row per entry (every session started in the period, or each user's first session when it started in the
 *   period) with `attributed`, its first campaign's cleaned `source`, `medium`, `campaign` and `value` (the `by` field),
 *   its `anchor` (that campaign_open, or the session start without one) and `until`, the end of its window.
 * - `hit`: the entries with the goal event from the anchor to the end of the window, both included.
 */
const entryCtes = (model: AttributionModel, sameSession: boolean, by: CampaignField) => {
  const entries =
    model === "session"
      ? `SELECT id, user_key, started_at, last_seen FROM sessions WHERE app_id=?1 AND started_at BETWEEN ?2 AND ?3`
      : `SELECT id, user_key, started_at, last_seen FROM (
           SELECT id, user_key, started_at, last_seen,
             row_number() OVER (PARTITION BY user_key ORDER BY started_at, id) position
           FROM sessions WHERE app_id=?1 AND user_key IS NOT NULL
         ) WHERE position=1 AND started_at BETWEEN ?2 AND ?3`;
  const fields = (["source", "medium", "campaign", by] as const).map(cleanSql).join(", ");
  // Same-session goals must happen in the entry session; with a window, any later session of the same user counts.
  const goalKey = sameSession ? "session_id" : "user_key";
  return `s AS (${entries}),
       f AS MATERIALIZED (SELECT s.*, ${firstCampaign(`json_array(ts, ${fields})`)} first FROM s),
       x AS MATERIALIZED (
         SELECT id, user_key, first IS NOT NULL attributed,
           json_extract(first,'$[1]') source, json_extract(first,'$[2]') medium, json_extract(first,'$[3]') campaign,
           json_extract(first,'$[4]') value, anchor,
           json_array(first IS NOT NULL, json_extract(first,'$[1]'), json_extract(first,'$[2]'), json_extract(first,'$[3]')) k,
           CASE WHEN ?5 IS NULL THEN max(last_seen, anchor) ELSE anchor + ?5 END until
         FROM (SELECT *, coalesce(json_extract(first,'$[0]'), started_at) anchor FROM f)
       ),
       g AS MATERIALIZED (
         SELECT ${goalKey} k, ts FROM events
         WHERE ?4 IS NOT NULL AND app_id=?1 AND kind='track' AND name=?4 AND ts>=?2 AND ${goalKey} IS NOT NULL
       ),
       hit AS MATERIALIZED (
         SELECT DISTINCT x.id FROM x JOIN g ON g.k=x.${sameSession ? "id" : "user_key"} AND g.ts BETWEEN x.anchor AND x.until
       )`;
};

/** The window of a report in days: the one asked for, 30 days for first users, or none (the same session). */
const windowOf = (model: AttributionModel, windowDays: number | undefined) =>
  windowDays ?? (model === "session" ? undefined : FIRST_USER_WINDOW_DAYS);

/**
 * Counts per campaign value for one attribution model. `value: null` is a campaign without that field.
 *
 * Entries, anchors and windows are those of the conversion report (see `campaignConversion`), so with the same goal
 * and window both reports count the same conversions: a goal counts from the campaign on, never before it, until the
 * end of the session (session model) or `windowDays` after the anchor (30 days for first users).
 */
export function attribution(db: DB, app: string, range: Range, query: AttributionQuery) {
  const { model, by, goal } = query;
  const windowDays = windowOf(model, query.windowDays);
  const rows = db
    .prepare(
      `WITH ${entryCtes(model, windowDays === undefined, by)}
       SELECT attributed, value, COUNT(*) n, SUM(id IN (SELECT id FROM hit)) converted
       FROM x GROUP BY attributed, value`,
    )
    .all(app, range.from, range.to, goal ?? null, windowDays === undefined ? null : windowDays * DAY_MS) as {
    attributed: number;
    value: string | null;
    n: number;
    converted: number;
  }[];

  const rate = (part: number, total: number) => (goal && total > 0 ? Number((part / total).toFixed(4)) : null);
  const groups = new Map<string | null, { count: number; converted: number }>();
  const unattributed = { count: 0, converted: 0 };
  for (const r of rows) {
    const target = r.attributed ? { count: Number(r.n), converted: Number(r.converted ?? 0) } : unattributed;
    if (r.attributed) groups.set(r.value, target);
    else {
      target.count += Number(r.n);
      target.converted += Number(r.converted ?? 0);
    }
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

const round = (n: number, digits: number) => Number(n.toFixed(digits));
const interval = (part: number, total: number) => {
  if (total <= 0) return null;
  const w = wilson(part, total);
  return { rate: round(w.rate, 4), low: round(w.low, 4), high: round(w.high, 4) };
};

/**
 * Conversion and production revenue per campaign (source / medium / campaign) for one attribution model.
 *
 * Each entry (a session, or a user's first session) is anchored at its first `campaign_open`, or at the session
 * start when it has none. A goal event or a revenue event counts only from that anchor on, so a conversion is never
 * credited to a campaign that came after it. The window ends at the session's last event (session model, default)
 * or `windowDays` after the anchor. A user counts once per row, and each revenue event once per row and user.
 */
export function campaignConversion(db: DB, app: string, range: Range, query: ConversionQuery) {
  const { model, goal } = query;
  const session = model === "session";
  const windowDays = windowOf(model, query.windowDays);
  const rows = db
    .prepare(
      `WITH ${entryCtes(model, windowDays === undefined, "campaign")},
       rv AS MATERIALIZED (
         SELECT id, user_key, ts, price_usd FROM revenue_events
         WHERE app_id=?1 AND coalesce(environment,'PRODUCTION')='PRODUCTION' AND user_key IS NOT NULL AND price_usd<>0 AND ts>=?2
       ),
       paid AS (
         SELECT k, user_key, sum(price_usd) net FROM (
           SELECT DISTINCT x.k, x.user_key, rv.id, rv.price_usd
           FROM x JOIN rv ON rv.user_key=x.user_key AND rv.ts BETWEEN x.anchor AND x.until
         ) GROUP BY k, user_key
       ),
       per_user AS (
         SELECT k, user_key, count(*) entries, sum(id IN (SELECT id FROM hit)) converted FROM x GROUP BY k, user_key
       )
       SELECT u.k, sum(u.entries) entries, count(u.user_key) users, sum(u.converted) converted,
         sum(u.user_key IS NOT NULL AND u.converted>0) converters, coalesce(sum(p.net),0) revenue, coalesce(sum(p.net>0),0) paying
       FROM per_user u LEFT JOIN paid p ON p.k=u.k AND p.user_key=u.user_key
       GROUP BY u.k`,
    )
    .all(app, range.from, range.to, goal ?? null, windowDays === undefined ? null : windowDays * DAY_MS) as {
    k: string;
    entries: number;
    users: number;
    converted: number;
    converters: number;
    revenue: number;
    paying: number;
  }[];
  // Without any production revenue event, revenue is unknown rather than zero.
  const revenueTracked = !!db
    .prepare("SELECT 1 FROM revenue_events WHERE app_id=? AND coalesce(environment,'PRODUCTION')='PRODUCTION' LIMIT 1")
    .get(app);

  type Totals = { entries: number; users: number; converted: number; converters: number; revenue: number; paying: number };
  const line = (t: Totals) => ({
    users: t.users,
    sessions: session ? t.entries : null,
    converters: goal ? t.converters : null,
    conversion: goal ? interval(t.converters, t.users) : null,
    convertedSessions: goal && session ? t.converted : null,
    sessionConversion: goal && session ? interval(t.converted, t.entries) : null,
    revenue: revenueTracked ? round(t.revenue, 2) : null,
    payingUsers: revenueTracked ? t.paying : null,
    revenuePerUser: revenueTracked && t.users > 0 ? round(t.revenue / t.users, 2) : null,
    smallSample: t.users < MIN_CAMPAIGN_USERS,
  });
  const zero: Totals = { entries: 0, users: 0, converted: 0, converters: 0, revenue: 0, paying: 0 };
  let unattributed = zero;
  const campaigns: (Totals & { source: string | null; medium: string | null; campaign: string | null })[] = [];
  for (const r of rows) {
    const [attributed, source, medium, campaign] = JSON.parse(r.k) as [number, string | null, string | null, string | null];
    const totals = {
      entries: Number(r.entries),
      users: Number(r.users),
      converted: Number(r.converted),
      converters: Number(r.converters),
      revenue: Number(r.revenue),
      paying: Number(r.paying),
    };
    if (attributed) campaigns.push({ source, medium, campaign, ...totals });
    else unattributed = totals;
  }
  const label = (c: (typeof campaigns)[number]) => [c.source, c.medium, c.campaign].map((v) => v ?? "").join("\0");
  campaigns.sort((a, b) => b.users - a.users || b.entries - a.entries || label(a).localeCompare(label(b)));
  const attributed = campaigns.reduce((sum, c) => sum + c.entries, 0);
  const total = attributed + unattributed.entries;
  const converted = campaigns.reduce((sum, c) => sum + c.converted, unattributed.converted);
  return {
    model,
    goal: goal ?? null,
    windowDays: windowDays ?? null,
    minUsers: MIN_CAMPAIGN_USERS,
    revenueTracked,
    total,
    attributed,
    converted: goal ? converted : null,
    conversion: goal ? interval(converted, total) : null,
    rows: campaigns.slice(0, MAX_ROWS).map(({ source, medium, campaign, ...t }) => ({ source, medium, campaign, ...line(t) })),
    otherRows: Math.max(0, campaigns.length - MAX_ROWS),
    unattributed: line(unattributed),
  };
}
