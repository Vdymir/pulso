// Deletes the rows of a person or of an app from the main database, a little at a time. erasures.ts puts it together with the
// telemetry of the backends, which has to go first.
import type { AppSpanRef } from "./backend-links.ts";
import { type DB, deleteInSteps, tx } from "./db.ts";

/** Every user_key a user's data can be stored under: the user ID and each linked anonymous ID. */
export const userKeys = (db: DB, app: string, user: string) =>
  new Set([
    user,
    ...db
      .prepare("SELECT anonymous_id FROM identities WHERE app_id=? AND user_id=?")
      .all(app, user)
      .map((r) => "anon:" + String(r.anonymous_id)),
  ]);

/** Tables whose rows belong to one user_key. */
const USER_TABLES = ["events", "sessions", "errors", "perf", "feedback", "survey_responses", "revenue_events", "rc_aliases"];
const MINE = "user_key IN (SELECT value FROM json_each(?))";

/** Traces of a person in one page. */
const TRACES = 200;
/**
 * Some of the traces of a person, whole, with the spans of theirs in each one. Once their backends have been unlinked, `forget`
 * deletes those spans, and the next page has others. In this order a stop in the middle loses nothing.
 */
export const tracesOf = (db: DB, app: string, user: string): { refs: AppSpanRef[]; forget: () => void } => {
  const keys = JSON.stringify([...userKeys(db, app, user)]);
  const rows = db
    .prepare(
      `SELECT rowid, trace_id traceId, COALESCE(span_id, '') spanId FROM perf WHERE app_id = ?1 AND ${MINE.replace("?", "?2")}
       AND trace_id IN (SELECT DISTINCT trace_id FROM perf WHERE app_id = ?1 AND ${MINE.replace("?", "?2")}
         AND trace_id IS NOT NULL LIMIT ${TRACES})`,
    )
    .all(app, keys) as { rowid: number; traceId: string; spanId: string }[];
  return {
    refs: rows.map(({ traceId, spanId }) => ({ traceId, spanId })),
    forget: () => {
      db.prepare("DELETE FROM perf WHERE rowid IN (SELECT value FROM json_each(?))").run(
        JSON.stringify(rows.map((r) => r.rowid)),
      );
    },
  };
};

/** Errors of one issue go together with its new counts, so an issue never shows what is no longer there. */
const eraseErrors = function* (db: DB, app: string, keys: string): Generator<void, void> {
  const next = db.prepare(`SELECT issue_id id FROM errors WHERE app_id = ? AND ${MINE} LIMIT 1`);
  for (;;) {
    const issue = next.get(app, keys) as { id: string } | undefined;
    if (!issue) return;
    tx(db, () => {
      db.prepare(`DELETE FROM errors WHERE app_id = ? AND ${MINE} AND issue_id = ?`).run(app, keys, issue.id);
      const last = db.prepare("SELECT * FROM errors WHERE app_id=? AND issue_id=? ORDER BY ts DESC LIMIT 1").get(app, issue.id);
      if (!last) return void db.prepare("DELETE FROM issues WHERE app_id=? AND id=?").run(app, issue.id);
      db.prepare(
        `UPDATE issues SET (count,fatal_count,first_seen,last_seen) =
        (SELECT count(*),sum(fatal),min(ts),max(ts) FROM errors WHERE issue_id=?),
        type=?,message=?,culprit=NULL,last_release=?,first_release=(SELECT app_version FROM errors WHERE issue_id=? ORDER BY ts LIMIT 1)
        WHERE app_id=? AND id=?`,
      ).run(issue.id, last.type!, last.message!, last.app_version!, issue.id, app, issue.id);
    });
    yield;
  }
};

export const eraseUserRows = function* (db: DB, app: string, user: string): Generator<void, void> {
  const keys = JSON.stringify([...userKeys(db, app, user)]);
  yield* eraseErrors(db, app, keys);
  for (const table of USER_TABLES)
    yield* deleteInSteps(
      db,
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE app_id = ? AND ${MINE} LIMIT ?)`,
      [app, keys],
    );
  // The names under which everything was found go last, and together.
  tx(db, () => {
    db.prepare("DELETE FROM revenue_events WHERE app_id=? AND (app_user_id=? OR original_app_user_id=?)").run(app, user, user);
    db.prepare("DELETE FROM rc_aliases WHERE app_id=? AND rc_app_user_id=?").run(app, user);
    db.prepare("DELETE FROM users WHERE app_id=? AND user_id=?").run(app, user);
    db.prepare("DELETE FROM identities WHERE app_id=? AND user_id=?").run(app, user);
  });
};

/** What backends send with. Without them nothing more of the app arrives from those. */
export const eraseCredentials = (db: DB, app: string) =>
  void db.prepare("DELETE FROM backend_credentials WHERE app_id = ?").run(app);

/** The tables that grow with an app's use. Rows that point to another table come before the rows they point to. */
const APP_TABLES = ["symbolications", ...USER_TABLES, "issues", "users", "identities"];

/**
 * Deletes an app with everything that belongs to it. SQLite could do it all from the last statement, but a large app
 * would then stop the server for seconds. That statement still deletes the smaller tables and what arrived meanwhile.
 */
export const eraseAppRows = function* (db: DB, app: string): Generator<void, void> {
  for (const table of APP_TABLES)
    yield* deleteInSteps(db, `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE app_id = ? LIMIT ?)`, [app]);
  // Each monitor takes its history with it, which may be a few thousand rows.
  for (const { id } of db.prepare("SELECT id FROM monitors WHERE app_id = ?").all(app) as { id: string }[]) {
    db.prepare("DELETE FROM monitors WHERE id = ?").run(id);
    yield;
  }
  db.prepare("DELETE FROM apps WHERE id = ?").run(app);
};
