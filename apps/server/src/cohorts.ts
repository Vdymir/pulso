// Saved dynamic cohorts: named segments of an app's users defined by properties (traits, platform, version,
// first seen) and behavior (events, purchases). A cohort stores only its definition, never a member list:
// membership is computed when it is read, so it follows new data, retention and user erasure on its own.
//
// Every condition compiles to one non-correlated subquery over a time-bounded slice of a single app, so
// SQLite evaluates each one once with the existing indexes. The definition, its size and the page of
// members a request returns are all capped.
import { z } from "zod";
import { type DB, parse } from "./db.ts";
import { DAY, nowMillis, shortId } from "./util.ts";

export const MAX_CONDITIONS = 10;
export const MAX_COHORTS = 100;
export const MAX_PAGE = 100;
export const MAX_DAYS = 365;

const days = z.number().int().min(1).max(MAX_DAYS);
const text = z.string().trim().min(1).max(200);
/** Trait and property keys. No quotes or brackets, so they are safe inside a JSON path. */
const key = z.string().regex(/^[A-Za-z0-9_:$@-][A-Za-z0-9_.:$@-]{0,63}$/, "use 1-64 letters, digits or _ . : $ @ -");

export const conditionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("trait"),
    key,
    op: z.enum(["eq", "neq", "contains", "gt", "lt", "exists", "not_exists"]),
    value: z.union([text, z.number().finite()]).optional(),
  }),
  z.object({ type: z.literal("platform"), op: z.enum(["eq", "neq"]), value: z.string().trim().min(1).max(40) }),
  z.object({ type: z.literal("app_version"), op: z.enum(["eq", "neq"]), value: z.string().trim().min(1).max(40) }),
  z.object({ type: z.literal("first_seen"), op: z.enum(["within", "before"]), days }),
  z.object({
    type: z.literal("event"),
    op: z.enum(["did", "did_not"]),
    kind: z.enum(["track", "screen"]).default("track"),
    name: z.string().trim().min(1).max(120),
    /** "did" means at least this many times in the window; "did_not" means fewer. */
    count: z.number().int().min(1).max(10_000).default(1),
    days,
    /** Only count events whose property equals this value. */
    where: z.object({ key, value: text }).optional(),
  }),
  z.object({ type: z.literal("revenue"), op: z.enum(["paid", "not_paid"]), days }),
]);
export type Condition = z.infer<typeof conditionSchema>;

export const definitionSchema = z
  .object({
    match: z.enum(["all", "any"]).default("all"),
    /** Population: users with a session in the last N days. */
    activeDays: days.default(30),
    conditions: z.array(conditionSchema).min(1).max(MAX_CONDITIONS),
  })
  .superRefine((d, ctx) => {
    d.conditions.forEach((c, i) => {
      if (c.type !== "trait") return;
      const needsValue = !["exists", "not_exists"].includes(c.op);
      const numeric = c.op === "gt" || c.op === "lt";
      if (needsValue && c.value === undefined)
        ctx.addIssue({ code: "custom", path: ["conditions", i, "value"], message: "value is required" });
      if (numeric && typeof c.value !== "number")
        ctx.addIssue({ code: "custom", path: ["conditions", i, "value"], message: "value must be a number" });
    });
  });
export type Definition = z.infer<typeof definitionSchema>;

export const cohortSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(""),
  definition: definitionSchema,
});
export type CohortInput = z.infer<typeof cohortSchema>;

export interface Cohort extends CohortInput {
  id: string;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

type Param = string | number | null;
type Sql = { sql: string; params: Param[] };

/** The users of `appId` that a condition selects, as a subquery returning user_key, and whether it negates it. */
const compileCondition = (appId: string, c: Condition, now: number, from: number): { set: Sql; negate: boolean } => {
  const since = (d: number) => now - d * DAY;
  switch (c.type) {
    case "trait": {
      const path = `$."${c.key}"`;
      const value = "json_extract(traits, ?)";
      const where =
        c.op === "exists" || c.op === "not_exists"
          ? { sql: "json_type(traits, ?) IS NOT NULL", params: [path] }
          : c.op === "contains"
            ? { sql: `instr(lower(CAST(${value} AS TEXT)), lower(?)) > 0`, params: [path, String(c.value)] }
            : c.op === "gt" || c.op === "lt"
              ? {
                  sql: `json_type(traits, ?) IN ('integer', 'real') AND ${value} ${c.op === "gt" ? ">" : "<"} ?`,
                  params: [path, path, Number(c.value)],
                }
              : { sql: `CAST(${value} AS TEXT) = ?`, params: [path, String(c.value)] };
      return {
        set: { sql: `SELECT user_id FROM users WHERE app_id = ? AND ${where.sql}`, params: [appId, ...where.params] },
        negate: c.op === "neq" || c.op === "not_exists",
      };
    }
    case "platform":
    case "app_version":
      // Any session in the cohort's active window: a user on two platforms matches both.
      return {
        set: {
          sql: `SELECT user_key FROM sessions WHERE app_id = ? AND last_seen >= ? AND ${c.type} = ? AND user_key IS NOT NULL`,
          params: [appId, from, c.value],
        },
        negate: c.op === "neq",
      };
    case "first_seen":
      return {
        set: {
          sql: `SELECT user_key FROM sessions WHERE app_id = ? AND user_key IS NOT NULL GROUP BY user_key HAVING MIN(started_at) >= ?`,
          params: [appId, since(c.days)],
        },
        negate: c.op === "before",
      };
    case "event": {
      const where = c.where ? " AND json_extract(props, ?) = ?" : "";
      return {
        set: {
          sql: `SELECT user_key FROM events WHERE app_id = ? AND kind = ? AND name = ? AND ts >= ? AND user_key IS NOT NULL${where}
                GROUP BY user_key HAVING COUNT(*) >= ?`,
          params: [appId, c.kind, c.name, since(c.days), ...(c.where ? [`$."${c.where.key}"`, c.where.value] : []), c.count],
        },
        negate: c.op === "did_not",
      };
    }
    case "revenue":
      return {
        set: {
          sql: `SELECT user_key FROM revenue_events WHERE app_id = ? AND ts >= ? AND price_usd > 0 AND user_key IS NOT NULL
                AND coalesce(environment, 'PRODUCTION') = 'PRODUCTION'`,
          params: [appId, since(c.days)],
        },
        negate: c.op === "not_paid",
      };
  }
};

/**
 * The SQL that lists the members of a definition: users with a session in the active window, filtered by
 * every condition (or any, with match "any"). Columns: user_key, first_seen, last_seen, sessions.
 */
export const compile = (appId: string, d: Definition, now: number): Sql => {
  const from = now - d.activeDays * DAY;
  const params: Param[] = [appId, from];
  const parts = d.conditions.map((c) => {
    const { set, negate } = compileCondition(appId, c, now, from);
    params.push(...set.params);
    return `p.user_key ${negate ? "NOT IN" : "IN"} (${set.sql})`;
  });
  return {
    sql: `SELECT p.user_key, p.first_seen, p.last_seen, p.sessions FROM (
            SELECT user_key, MIN(started_at) first_seen, MAX(last_seen) last_seen, COUNT(*) sessions
            FROM sessions WHERE app_id = ? AND last_seen >= ? AND user_key IS NOT NULL GROUP BY user_key
          ) p WHERE ${parts.join(d.match === "any" ? " OR " : " AND ")}`,
    params,
  };
};

export interface Member {
  userKey: string;
  firstSeen: number;
  lastSeen: number;
  sessions: number;
}

export interface Membership {
  size: number;
  /** Users with a session in the active window, before conditions. */
  population: number;
  members: Member[];
  /** Pass as `cursor` to get the next page, or null on the last page. */
  nextCursor: string | null;
  computedAt: number;
}

/** Keyset cursor over (last_seen DESC, user_key ASC). */
const encodeCursor = (m: Member) => Buffer.from(JSON.stringify([m.lastSeen, m.userKey])).toString("base64url");
const decodeCursor = (cursor: string | undefined): [number, string] | null => {
  if (!cursor) return null;
  const value = parse<unknown>(Buffer.from(cursor, "base64url").toString());
  return Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "string" ? [value[0], value[1]] : null;
};
export const validCursor = (cursor: string | undefined) => cursor === undefined || decodeCursor(cursor) !== null;

type CohortRow = {
  id: string;
  name: string;
  description: string;
  definition: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
};

const toCohort = (r: CohortRow): Cohort => ({
  id: r.id,
  name: r.name,
  description: r.description,
  definition: definitionSchema.parse(parse(r.definition)),
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export const createCohorts = (db: DB, now: () => number = nowMillis) => {
  const q = {
    list: db.prepare("SELECT * FROM cohorts WHERE app_id = ? ORDER BY name COLLATE NOCASE, created_at"),
    get: db.prepare("SELECT * FROM cohorts WHERE app_id = ? AND id = ?"),
    count: db.prepare("SELECT COUNT(*) n FROM cohorts WHERE app_id = ?"),
    byName: db.prepare("SELECT id FROM cohorts WHERE app_id = ? AND name = ? COLLATE NOCASE"),
    insert: db.prepare(
      "INSERT INTO cohorts (id, app_id, name, description, definition, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    update: db.prepare(
      "UPDATE cohorts SET name = ?, description = ?, definition = ?, updated_at = ? WHERE app_id = ? AND id = ?",
    ),
    delete: db.prepare("DELETE FROM cohorts WHERE app_id = ? AND id = ?"),
    population: db.prepare(
      "SELECT COUNT(DISTINCT user_key) n FROM sessions WHERE app_id = ? AND last_seen >= ? AND user_key IS NOT NULL",
    ),
  };

  const list = (appId: string) => (q.list.all(appId) as CohortRow[]).map(toCohort);
  const get = (appId: string, id: string) => {
    const row = q.get.get(appId, id) as CohortRow | undefined;
    return row ? toCohort(row) : null;
  };
  /** Whether another cohort of the app already uses this name. */
  const nameTaken = (appId: string, name: string, except?: string) => {
    const row = q.byName.get(appId, name) as { id: string } | undefined;
    return !!row && row.id !== except;
  };
  const full = (appId: string) => Number((q.count.get(appId) as { n: number }).n) >= MAX_COHORTS;

  const create = (appId: string, input: CohortInput, createdBy: string | null): Cohort => {
    const id = shortId();
    const at = now();
    q.insert.run(id, appId, input.name, input.description, JSON.stringify(input.definition), createdBy, at, at);
    return get(appId, id) as Cohort;
  };
  const update = (appId: string, id: string, input: CohortInput): Cohort | null => {
    const res = q.update.run(input.name, input.description, JSON.stringify(input.definition), now(), appId, id);
    return res.changes ? get(appId, id) : null;
  };
  const remove = (appId: string, id: string) => q.delete.run(appId, id).changes > 0;

  /** Members of a definition, newest activity first, one bounded page at a time. */
  const members = (appId: string, d: Definition, options: { limit?: number; cursor?: string } = {}): Membership => {
    const at = now();
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50) || 50, 1), MAX_PAGE);
    const { sql, params } = compile(appId, d, at);
    const population = Number((q.population.get(appId, at - d.activeDays * DAY) as { n: number }).n);
    const after = decodeCursor(options.cursor);
    // One evaluation gives both the total and the page: the window count runs before the cursor filter.
    const rows = db
      .prepare(
        `SELECT * FROM (SELECT *, COUNT(*) OVER () size FROM (${sql})) ${after ? "WHERE last_seen < ? OR (last_seen = ? AND user_key > ?)" : ""}
         ORDER BY last_seen DESC, user_key ASC LIMIT ?`,
      )
      .all(...params, ...(after ? [after[0], after[0], after[1]] : []), limit + 1) as {
      user_key: string;
      first_seen: number;
      last_seen: number;
      sessions: number;
      size: number;
    }[];
    // A cursor past the last member returns no rows, so count separately only then.
    const size = rows[0]
      ? Number(rows[0].size)
      : Number((db.prepare(`SELECT COUNT(*) n FROM (${sql})`).get(...params) as { n: number }).n);
    const page = rows.slice(0, limit).map((r) => ({
      userKey: r.user_key,
      firstSeen: Number(r.first_seen),
      lastSeen: Number(r.last_seen),
      sessions: Number(r.sessions),
    }));
    const last = page.at(-1);
    return {
      size,
      population,
      members: page,
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
      computedAt: at,
    };
  };

  return { list, get, nameTaken, full, create, update, remove, members };
};
export type Cohorts = ReturnType<typeof createCohorts>;
