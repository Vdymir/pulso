// Saved reports: customizable dashboards per app.
//
// A report is a named, ordered list of widgets with a date range and filters, stored per app. Private reports
// are visible only to the principal that created them; shared reports are visible to everyone who can read the
// app. Running a report only reads data, and every query is bounded: an indexed app and time range, at most
// MAX_RANGE_DAYS days, MAX_WIDGETS widgets, short top lists and a time budget per run.
import { DateTime } from "effect";
import { z } from "zod";
import type { Principal } from "./access.ts";
import { type DB, parse } from "./db.ts";
import type { Row } from "./metrics.ts";
import { DAY, nowMillis, shortId } from "./util.ts";

export const MAX_WIDGETS = 12;
export const MAX_REPORTS_PER_APP = 100;
export const MAX_RANGE_DAYS = 366;
export const MAX_LIST = 20;
/** After this many milliseconds of one run, the remaining widgets are skipped instead of computed. */
export const RUN_BUDGET_MS = 3_000;

export const METRICS = ["active_users", "sessions", "crash_free_sessions", "events", "errors", "crashes"] as const;
export type Metric = (typeof METRICS)[number];

const name = z.string().trim().min(1).max(80);
const label = z.string().trim().max(120);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => Number.isFinite(Date.parse(`${v}T00:00:00Z`)), "Invalid date");

const rangeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("relative"), days: z.number().int().min(1).max(365) }),
  z
    .object({ type: z.literal("absolute"), from: isoDate, to: isoDate })
    .refine((r) => r.from <= r.to, "The start must not be after the end")
    .refine(
      (r) => (Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / DAY < MAX_RANGE_DAYS,
      `Use at most ${MAX_RANGE_DAYS} days`,
    ),
]);

const filtersSchema = z.object({
  platforms: z.array(label.min(1).max(40)).max(10).default([]),
  appVersions: z.array(label.min(1).max(40)).max(20).default([]),
});

const widgetBase = { id: z.string().regex(/^[\w-]{1,40}$/), title: label.optional() };
/** An optional event name narrows the events metric to one event. */
const eventName = z.string().trim().min(1).max(120).optional();

export const widgetSchema = z.discriminatedUnion("type", [
  z.object({ ...widgetBase, type: z.literal("kpi"), metric: z.enum(METRICS), event: eventName }),
  z.object({ ...widgetBase, type: z.literal("trend"), metric: z.enum(METRICS), event: eventName }),
  z.object({
    ...widgetBase,
    type: z.literal("top_events"),
    kind: z.enum(["track", "screen"]).default("track"),
    limit: z.number().int().min(1).max(MAX_LIST).default(10),
  }),
  z.object({
    ...widgetBase,
    type: z.literal("breakdown"),
    dimension: z.enum(["platform", "app_version"]),
    metric: z.enum(["sessions", "active_users", "crash_free_sessions"]),
    limit: z.number().int().min(1).max(MAX_LIST).default(10),
  }),
  z.object({
    ...widgetBase,
    type: z.literal("top_issues"),
    fatalOnly: z.boolean().default(false),
    limit: z.number().int().min(1).max(MAX_LIST).default(10),
  }),
]);
export type Widget = z.infer<typeof widgetSchema>;

export const definitionSchema = z.object({
  range: rangeSchema,
  filters: filtersSchema.default({ platforms: [], appVersions: [] }),
  widgets: z
    .array(widgetSchema)
    .max(MAX_WIDGETS)
    .refine((ws) => new Set(ws.map((w) => w.id)).size === ws.length, "Widget IDs must be unique"),
});
export type Definition = z.infer<typeof definitionSchema>;

export const reportSchema = z.object({
  name,
  description: z.string().trim().max(500).default(""),
  visibility: z.enum(["private", "shared"]).default("private"),
  definition: definitionSchema,
});
/** An update must say which revision it edits, so a stale tab cannot overwrite newer work. */
export const reportUpdateSchema = reportSchema.extend({ revision: z.number().int().min(1) });
export type ReportInput = z.infer<typeof reportSchema>;

type ReportRow = {
  id: string;
  app_id: string;
  name: string;
  description: string;
  visibility: "private" | "shared";
  owner_id: string;
  owner_name: string | null;
  definition: string;
  revision: number;
  created_at: number;
  updated_at: number;
  updated_by: string | null;
};

type Range = { from: number; to: number; days: number };

const isoDay = (dayNumber: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(dayNumber * DAY));
const round = (n: number, digits = 4) => Number(n.toFixed(digits));

/** The time span of a saved range, ending no later than now. */
export const resolveRange = (range: Definition["range"], now: number): Range => {
  const today = Math.floor(now / DAY) * DAY;
  if (range.type === "relative") return { from: today - (range.days - 1) * DAY, to: now, days: range.days };
  const from = Date.parse(`${range.from}T00:00:00Z`);
  const to = Math.min(Date.parse(`${range.to}T00:00:00Z`) + DAY - 1, now);
  return { from, to: Math.max(to, from), days: Math.round((Date.parse(`${range.to}T00:00:00Z`) - from) / DAY) + 1 };
};

/** The span of the same length right before `r`, for comparisons. */
const previousOf = (r: Range): Range => ({ from: r.from - r.days * DAY, to: r.from - 1, days: r.days });

export type WidgetResult =
  | { id: string; type: "kpi"; value: number | null; previous: number | null }
  | { id: string; type: "trend"; points: { day: string; value: number | null }[] }
  | { id: string; type: "top_events"; rows: { name: string; count: number; users: number }[] }
  | { id: string; type: "breakdown"; rows: { value: string; metric: number | null }[] }
  | {
      id: string;
      type: "top_issues";
      rows: { id: string; type: string; message: string; count: number; fatal: number; users: number }[];
    }
  | { id: string; type: Widget["type"]; skipped: true };

export const createReports = (db: DB, config: { now?: () => number; budgetMs?: number; clock?: () => number } = {}) => {
  const now = config.now ?? nowMillis;
  const budget = config.budgetMs ?? RUN_BUDGET_MS;
  const clock = config.clock ?? (() => performance.now());
  const all = (sql: string, params: (string | number)[]) => db.prepare(sql).all(...params) as Row[];
  const one = (sql: string, params: (string | number)[]) => (db.prepare(sql).get(...params) ?? {}) as Row;

  // ───────── Stored definitions ─────────

  const owns = (row: ReportRow, p: Principal) => row.owner_id === p.id;
  const visible = (row: ReportRow, p: Principal) => row.visibility === "shared" || owns(row, p);

  const describe = (row: ReportRow, p: Principal) => {
    const writer = p.permissions.has("write");
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      visibility: row.visibility,
      owner: { id: row.owner_id, name: row.owner_name },
      mine: owns(row, p),
      canEdit: writer && visible(row, p),
      canDelete: writer && (owns(row, p) || (row.visibility === "shared" && p.permissions.has("manage"))),
      revision: row.revision,
      definition: definitionSchema.parse(parse(row.definition)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };
  type Report = ReturnType<typeof describe>;

  const find = (appId: string, id: string, p: Principal) => {
    const row = db.prepare("SELECT * FROM reports WHERE app_id = ? AND id = ?").get(appId, id) as ReportRow | undefined;
    // Someone else's private report looks the same as one that does not exist.
    return row && visible(row, p) ? row : null;
  };

  const list = (appId: string, p: Principal) =>
    (
      db
        .prepare(
          "SELECT * FROM reports WHERE app_id = ? AND (visibility = 'shared' OR owner_id = ?) ORDER BY name COLLATE NOCASE, id LIMIT ?",
        )
        .all(appId, p.id, MAX_REPORTS_PER_APP) as ReportRow[]
    ).map((r) => describe(r, p));

  const get = (appId: string, id: string, p: Principal) => {
    const row = find(appId, id, p);
    return row ? describe(row, p) : null;
  };

  const count = (appId: string) =>
    Number((db.prepare("SELECT COUNT(*) n FROM reports WHERE app_id = ?").get(appId) as { n: number }).n);

  const create = (appId: string, input: ReportInput, p: Principal) => {
    const id = shortId();
    const at = now();
    db.prepare(
      `INSERT INTO reports (id, app_id, name, description, visibility, owner_id, owner_name, definition, revision, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).run(
      id,
      appId,
      input.name,
      input.description,
      input.visibility,
      p.id,
      p.email ?? p.name,
      JSON.stringify(input.definition),
      at,
      at,
      p.id,
    );
    return get(appId, id, p) as Report;
  };

  type UpdateOutcome = { report: Report } | { error: "not found" | "conflict" | "owner only" };

  const update = (appId: string, id: string, input: ReportInput & { revision: number }, p: Principal): UpdateOutcome => {
    const row = find(appId, id, p);
    if (!row) return { error: "not found" };
    // Only the owner may change who sees a report, so nobody can hide a shared report from its owner's team.
    if (input.visibility !== row.visibility && !owns(row, p)) return { error: "owner only" };
    const changed = db
      .prepare(
        `UPDATE reports SET name = ?, description = ?, visibility = ?, definition = ?, revision = revision + 1, updated_at = ?, updated_by = ?
         WHERE app_id = ? AND id = ? AND revision = ?`,
      )
      .run(
        input.name,
        input.description,
        input.visibility,
        JSON.stringify(input.definition),
        now(),
        p.id,
        appId,
        id,
        input.revision,
      );
    if (Number(changed.changes) === 0) return { error: "conflict" };
    return { report: get(appId, id, p) as Report };
  };

  const remove = (appId: string, id: string, p: Principal): { report: Report } | { error: "not found" | "forbidden" } => {
    const row = find(appId, id, p);
    if (!row) return { error: "not found" };
    const report = describe(row, p);
    if (!report.canDelete) return { error: "forbidden" };
    db.prepare("DELETE FROM reports WHERE app_id = ? AND id = ?").run(appId, id);
    return { report };
  };

  /** Deletes the private reports of a principal that no longer exists. Returns how many went. */
  const dropPrivate = (ownerId: string) =>
    Number(db.prepare("DELETE FROM reports WHERE owner_id = ? AND visibility = 'private'").run(ownerId).changes);

  // ───────── Running a report ─────────

  /** SQL and parameters for the report filters, on a table with `platform` and `app_version` columns. */
  const filterSql = (f: Definition["filters"]) => {
    const parts: string[] = [];
    const params: string[] = [];
    if (f.platforms.length) {
      parts.push(`AND platform IN (${f.platforms.map(() => "?").join(",")})`);
      params.push(...f.platforms);
    }
    if (f.appVersions.length) {
      parts.push(`AND app_version IN (${f.appVersions.map(() => "?").join(",")})`);
      params.push(...f.appVersions);
    }
    return { sql: parts.join(" "), params };
  };

  /** Table, time column, value expression and extra condition of each metric. */
  const metricSource = (metric: Metric, event: string | undefined) => {
    switch (metric) {
      case "active_users":
        return { table: "sessions", ts: "started_at", value: "COUNT(DISTINCT user_key)", where: "", params: [] };
      case "sessions":
        return { table: "sessions", ts: "started_at", value: "COUNT(*)", where: "", params: [] };
      case "crash_free_sessions":
        return {
          table: "sessions",
          ts: "started_at",
          value: "CASE WHEN COUNT(*) > 0 THEN 1.0 - CAST(SUM(crashed) AS REAL) / COUNT(*) END",
          where: "",
          params: [],
        };
      case "events":
        return {
          table: "events",
          ts: "ts",
          value: "COUNT(*)",
          where: event ? "AND kind IN ('track', 'screen') AND name = ?" : "AND kind IN ('track', 'screen')",
          params: event ? [event] : [],
        };
      case "errors":
        return { table: "errors", ts: "ts", value: "COUNT(*)", where: "", params: [] };
      case "crashes":
        return { table: "errors", ts: "ts", value: "COUNT(*)", where: "AND fatal = 1", params: [] };
    }
  };

  const metricValue = (appId: string, metric: Metric, event: string | undefined, r: Range, f: Definition["filters"]) => {
    const s = metricSource(metric, event);
    const filters = filterSql(f);
    const v = one(`SELECT ${s.value} v FROM ${s.table} WHERE app_id = ? AND ${s.ts} BETWEEN ? AND ? ${s.where} ${filters.sql}`, [
      appId,
      r.from,
      r.to,
      ...s.params,
      ...filters.params,
    ]).v;
    return v === null || v === undefined ? null : metric === "crash_free_sessions" ? round(Number(v)) : Number(v);
  };

  const trend = (appId: string, metric: Metric, event: string | undefined, r: Range, f: Definition["filters"]) => {
    const s = metricSource(metric, event);
    const filters = filterSql(f);
    const rows = all(
      `SELECT ${s.ts} / ${DAY} day, ${s.value} v FROM ${s.table}
       WHERE app_id = ? AND ${s.ts} BETWEEN ? AND ? ${s.where} ${filters.sql} GROUP BY day`,
      [appId, r.from, r.to, ...s.params, ...filters.params],
    );
    const byDay = new Map(rows.map((x) => [Number(x.day), x.v === null ? null : Number(x.v)]));
    // Days without data are zero for counts and unknown for rates.
    const empty = metric === "crash_free_sessions" ? null : 0;
    const points: { day: string; value: number | null }[] = [];
    for (let d = Math.floor(r.from / DAY); d <= Math.floor(r.to / DAY); d++) {
      const v = byDay.has(d) ? (byDay.get(d) as number | null) : empty;
      points.push({ day: isoDay(d), value: v === null ? null : metric === "crash_free_sessions" ? round(v) : v });
    }
    return points;
  };

  const runWidget = (appId: string, w: Widget, r: Range, f: Definition["filters"]): WidgetResult => {
    const filters = filterSql(f);
    switch (w.type) {
      case "kpi":
        return {
          id: w.id,
          type: "kpi",
          value: metricValue(appId, w.metric, w.event, r, f),
          previous: metricValue(appId, w.metric, w.event, previousOf(r), f),
        };
      case "trend":
        return { id: w.id, type: "trend", points: trend(appId, w.metric, w.event, r, f) };
      case "top_events":
        return {
          id: w.id,
          type: "top_events",
          rows: all(
            `SELECT name, COUNT(*) count, COUNT(DISTINCT user_key) users FROM events
             WHERE app_id = ? AND kind = ? AND ts BETWEEN ? AND ? ${filters.sql}
             GROUP BY name ORDER BY count DESC, name LIMIT ?`,
            [appId, w.kind, r.from, r.to, ...filters.params, w.limit],
          ).map((x) => ({ name: String(x.name), count: Number(x.count), users: Number(x.users) })),
        };
      case "breakdown": {
        const s = metricSource(w.metric, undefined);
        return {
          id: w.id,
          type: "breakdown",
          rows: all(
            `SELECT COALESCE(${w.dimension}, 'unknown') value, ${s.value} metric, COUNT(*) n FROM sessions
             WHERE app_id = ? AND started_at BETWEEN ? AND ? ${filters.sql}
             GROUP BY value ORDER BY n DESC, value LIMIT ?`,
            [appId, r.from, r.to, ...filters.params, w.limit],
          ).map((x) => ({
            value: String(x.value),
            metric: x.metric === null ? null : w.metric === "crash_free_sessions" ? round(Number(x.metric)) : Number(x.metric),
          })),
        };
      }
      case "top_issues":
        return {
          id: w.id,
          type: "top_issues",
          rows: all(
            `SELECT i.id, i.type, i.message, e.count, e.fatal, e.users FROM (
               SELECT issue_id, COUNT(*) count, SUM(fatal) fatal, COUNT(DISTINCT user_key) users FROM errors
               WHERE app_id = ? AND ts BETWEEN ? AND ? ${w.fatalOnly ? "AND fatal = 1" : ""} ${filters.sql}
               GROUP BY issue_id ORDER BY count DESC LIMIT ?
             ) e JOIN issues i ON i.id = e.issue_id ORDER BY e.count DESC, i.id`,
            [appId, r.from, r.to, ...filters.params, w.limit],
          ).map((x) => ({
            id: String(x.id),
            type: String(x.type),
            message: String(x.message).slice(0, 300),
            count: Number(x.count),
            fatal: Number(x.fatal ?? 0),
            users: Number(x.users),
          })),
        };
    }
  };

  /** Computes every widget in order. Widgets left when the time budget runs out come back as skipped. */
  const run = (appId: string, definition: Definition) => {
    const range = resolveRange(definition.range, now());
    const started = clock();
    const widgets = definition.widgets.map((w, i): WidgetResult => {
      if (i > 0 && clock() - started > budget) return { id: w.id, type: w.type, skipped: true };
      return runWidget(appId, w, range, definition.filters);
    });
    return {
      range: { from: range.from, to: range.to, days: range.days },
      widgets,
      truncated: widgets.some((w) => "skipped" in w),
    };
  };

  /** Recent platforms, app versions and event names, to suggest filter values and widget events. */
  const suggestions = (appId: string) => {
    const since = now() - 90 * DAY;
    const values = (sql: string) => all(sql, [appId, since]).map((x) => String(x.v));
    return {
      platforms: values(
        "SELECT platform v FROM sessions WHERE app_id = ? AND started_at >= ? AND platform IS NOT NULL GROUP BY platform ORDER BY COUNT(*) DESC LIMIT 20",
      ),
      appVersions: values(
        "SELECT app_version v FROM sessions WHERE app_id = ? AND started_at >= ? AND app_version IS NOT NULL GROUP BY app_version ORDER BY MAX(started_at) DESC LIMIT 30",
      ),
      events: values(
        "SELECT name v FROM events WHERE app_id = ? AND ts >= ? AND kind IN ('track', 'screen') GROUP BY name ORDER BY COUNT(*) DESC LIMIT 50",
      ),
    };
  };

  return { list, get, count, create, update, remove, dropPrivate, run, suggestions };
};

export type Reports = ReturnType<typeof createReports>;
export type Report = NonNullable<ReturnType<Reports["get"]>>;
