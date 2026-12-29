import { type BackendLinks, createBackendLinks } from "./backend-links.ts";
import type { DB } from "./db.ts";
import { userKeys } from "./erase.ts";

/** Most items one page of a session timeline returns, and the default page size. */
export const SESSION_PAGE_MAX = 1000;
export const SESSION_PAGE_DEFAULT = 500;
/** Most sessions the per-user session list returns. */
export const SESSION_LIST_MAX = 100;

export type SessionItemKind = "track" | "screen" | "error" | "crash" | "perf" | "feedback";

export interface SessionItem {
  /** Stable order key within one timestamp: `<source>:<row id>`. Also the cursor of the next page. */
  key: string;
  ts: number;
  kind: SessionItemKind;
  title: string;
  /** Event properties (JSON), a measured value with its unit, or null. */
  detail: string | null;
  /** Issue ID for errors and crashes, feedback ID for feedback. */
  ref: string | null;
  /** Only in measurements of a request that a backend may have continued: the trace to look at. */
  traceId?: string;
}

export interface SessionSummary {
  id: string;
  startedAt: number;
  lastSeen: number;
  durationMs: number;
  platform: string | null;
  appVersion: string | null;
  events: number;
  crashed: boolean;
}

type Row = Record<string, string | number | null>;
const str = (v: string | number | null | undefined) => (v === null || v === undefined ? null : String(v));

/**
 * Session drill-down for one user: every stored event, screen, error, performance sample and feedback
 * item that the SDK sent with this session ID, in chronological order and in bounded pages.
 *
 * Scope. Rows count only when their `user_key` is the user or one of their linked anonymous IDs, the
 * same set erasure deletes, so a session shared by two people (sign-out and sign-in without a new session)
 * never shows the other person's activity, and erased or expired data is simply gone.
 *
 * Detached crashes. SDKs report fatal crashes from the previous run without a session ID. They are never
 * placed in a session; `detachedCrashes` only counts this user's detached crashes whose time falls inside
 * the session window, so the dashboard can point to them without claiming they belong here.
 *
 * `session` is the stored session row only while it belongs to this user: it follows whoever was signed in
 * last, so after a hand-over it is null and `window` (the span of the user's own rows) describes the session.
 */
export const sessionTimelines = (db: DB, links: BackendLinks = createBackendLinks(db)) => {
  const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params) as Row[];
  const get = (sql: string, ...params: (string | number)[]) => (db.prepare(sql).get(...params) ?? {}) as Row;

  const keysOf = (appId: string, userKey: string) => [...userKeys(db, appId, userKey)];
  const inList = (n: number) => Array.from({ length: n }, () => "?").join(",");

  /** The traces of the measurements of a page that a backend continued, or was asked to. */
  const tracesOf = (appId: string, items: readonly SessionItem[]) => {
    const ids = items.filter((i) => i.kind === "perf").map((i) => i.key.slice(2));
    if (ids.length === 0) return new Map<string, string>();
    const rows = all(
      "SELECT id, trace_id, propagated FROM perf WHERE id IN (SELECT value FROM json_each(?)) AND trace_id IS NOT NULL",
      JSON.stringify(ids),
    );
    const present = links.present(
      appId,
      rows.map((r) => String(r.trace_id)),
    );
    return new Map(
      rows
        .filter((r) => r.propagated === 1 || present.has(String(r.trace_id)))
        .map((r) => [`p:${String(r.id)}`, String(r.trace_id)]),
    );
  };

  const summary = (r: Row): SessionSummary => ({
    id: String(r.id),
    startedAt: Number(r.started_at),
    lastSeen: Number(r.last_seen),
    durationMs: Number(r.duration_ms ?? 0),
    platform: str(r.platform),
    appVersion: str(r.app_version),
    events: Number(r.events ?? 0),
    crashed: Number(r.crashed) === 1,
  });

  /**
   * The user's most recent sessions, newest first, built from the user's own rows rather than the
   * `sessions` table: that row follows whoever was signed in last, so it can belong to someone else.
   * `crashed` only counts crashes the SDK reported with this session ID, never detached ones.
   */
  const list = (appId: string, userKey: string, limit = 30) => {
    const keys = keysOf(appId, userKey);
    const k = inList(keys.length);
    // Unary + keeps SQLite from choosing a session index for IS NOT NULL over a selective user lookup.
    const n = Math.min(Math.max(Math.trunc(limit) || 30, 1), SESSION_LIST_MAX);
    const rows = all(
      `SELECT session_id, MIN(ts) started_at, MAX(ts) last_seen, SUM(n) items, SUM(crashes) crashes, MAX(platform) platform,
              MAX(app_version) app_version
       FROM (
         SELECT session_id, ts, 1 n, 0 crashes, platform, app_version FROM events WHERE app_id = ? AND user_key IN (${k}) AND +session_id IS NOT NULL
         UNION ALL SELECT session_id, ts, 1, fatal, platform, app_version FROM errors WHERE app_id = ? AND user_key IN (${k}) AND +session_id IS NOT NULL
         UNION ALL SELECT session_id, ts, 1, 0, platform, app_version FROM perf WHERE app_id = ? AND user_key IN (${k}) AND +session_id IS NOT NULL
         UNION ALL SELECT session_id, created_at, 1, 0, platform, app_version FROM feedback WHERE app_id = ? AND user_key IN (${k}) AND +session_id IS NOT NULL
       ) GROUP BY session_id ORDER BY started_at DESC, session_id LIMIT ?`,
      ...[appId, ...keys],
      ...[appId, ...keys],
      ...[appId, ...keys],
      ...[appId, ...keys],
      n + 1,
    );
    return {
      userKey,
      sessions: rows.slice(0, n).map((r) => ({
        id: String(r.session_id),
        startedAt: Number(r.started_at),
        lastSeen: Number(r.last_seen),
        items: Number(r.items),
        crashed: Number(r.crashes) > 0,
        platform: str(r.platform),
        appVersion: str(r.app_version),
      })),
      truncated: rows.length > n,
    };
  };

  const detail = (
    appId: string,
    userKey: string,
    sessionId: string,
    opts: { limit?: number | undefined; after?: { ts: number; key: string } | undefined } = {},
  ) => {
    const keys = keysOf(appId, userKey);
    const k = inList(keys.length);
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? SESSION_PAGE_DEFAULT) || SESSION_PAGE_DEFAULT, 1), SESSION_PAGE_MAX);
    // One scoped source per table. `+user_key` keeps SQLite on the session index: a session has fewer rows than its
    // user. Feedback exposes neither the email nor the screenshot.
    const sources = `
      SELECT ts, 'e:' || id k, kind, name title, props detail, NULL ref FROM events
        WHERE app_id = ? AND session_id = ? AND +user_key IN (${k}) AND kind IN ('track', 'screen')
      UNION ALL
      SELECT ts, 'x:' || id, CASE WHEN fatal = 1 THEN 'crash' ELSE 'error' END, type || ': ' || substr(message, 1, 300), NULL, issue_id
        FROM errors WHERE app_id = ? AND session_id = ? AND +user_key IN (${k})
      UNION ALL
      SELECT ts, 'p:' || id, 'perf', name,
        CASE WHEN value = CAST(value AS INTEGER) THEN CAST(CAST(value AS INTEGER) AS TEXT) ELSE CAST(value AS TEXT) END || ' ' || unit, NULL FROM perf
        WHERE app_id = ? AND session_id = ? AND +user_key IN (${k})
      UNION ALL
      SELECT created_at, 'f:' || id, 'feedback', kind || ': ' || substr(message, 1, 120), NULL, id FROM feedback
        WHERE app_id = ? AND session_id = ? AND +user_key IN (${k})`;
    const scope = [appId, sessionId, ...keys];
    const params = [...scope, ...scope, ...scope, ...scope];

    const counts = all(`SELECT kind, COUNT(*) n, MIN(ts) first, MAX(ts) last FROM (${sources}) GROUP BY kind`, ...params);
    const total = counts.reduce((s, r) => s + Number(r.n), 0);
    const session = get(`SELECT * FROM sessions WHERE app_id = ? AND id = ? AND user_key IN (${k})`, appId, sessionId, ...keys);
    if (total === 0 && session.id === undefined) return null;

    const after = opts.after;
    const page = all(
      `SELECT * FROM (${sources}) ${after ? "WHERE ts > ? OR (ts = ? AND k > ?)" : ""} ORDER BY ts, k LIMIT ?`,
      ...params,
      ...(after ? [after.ts, after.ts, after.key] : []),
      limit + 1,
    );
    const items: SessionItem[] = page.slice(0, limit).map((r) => ({
      key: String(r.k),
      ts: Number(r.ts),
      kind: String(r.kind) as SessionItemKind,
      title: String(r.title),
      detail: str(r.detail),
      ref: str(r.ref),
    }));
    const traces = tracesOf(appId, items);
    for (const item of items) {
      const traceId = traces.get(item.key);
      if (traceId !== undefined) item.traceId = traceId;
    }
    const last = items.at(-1);

    // The window the session covers: its stored bounds, widened by any item outside them.
    const firsts = counts.map((r) => Number(r.first)),
      lasts = counts.map((r) => Number(r.last));
    const from = Math.min(...firsts, session.id !== undefined ? Number(session.started_at) : Infinity);
    const to = Math.max(...lasts, session.id !== undefined ? Number(session.last_seen) : -Infinity);
    const detached = get(
      `SELECT COUNT(*) n FROM errors WHERE app_id = ? AND user_key IN (${k}) AND session_id IS NULL AND fatal = 1
       AND ts BETWEEN ? AND ?`,
      appId,
      ...keys,
      from,
      to,
    );
    const count = (kind: SessionItemKind) => Number(counts.find((r) => r.kind === kind)?.n ?? 0);
    return {
      userKey,
      sessionId,
      session: session.id !== undefined ? summary(session) : null,
      window: { from, to },
      counts: {
        total,
        track: count("track"),
        screen: count("screen"),
        error: count("error"),
        crash: count("crash"),
        perf: count("perf"),
        feedback: count("feedback"),
      },
      detachedCrashes: Number(detached.n ?? 0),
      items,
      next: page.length > limit && last ? { ts: last.ts, key: last.key } : null,
    };
  };

  return { list, detail };
};
