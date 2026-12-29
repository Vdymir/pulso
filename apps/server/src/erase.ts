import { Effect } from "effect";
import { createBackendLinks } from "./backend-links.ts";
import { createBackendLogLinks } from "./backend-log-links.ts";
import { eraseBackendLogs } from "./backend-logs.ts";
import { eraseBackendTraces } from "./backend-traces.ts";
import { tx, type DB } from "./db.ts";
import { nowMillis } from "./util.ts";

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

export function eraseUser(db: DB, app: string, user: string, now: () => number = nowMillis) {
  tx(db, () => {
    const keys = userKeys(db, app, user);
    const affected = new Set<string>();
    const spans = db.prepare(
      `SELECT trace_id traceId, COALESCE(span_id, '') spanId FROM perf WHERE app_id=? AND user_key=? AND trace_id IS NOT NULL`,
    );
    const refs = [...keys].flatMap((key) => spans.all(app, key) as { traceId: string; spanId: string }[]);
    createBackendLinks(db).unlink(app, refs);
    createBackendLogLinks(db, now).unlink(
      app,
      refs.map((ref) => ref.traceId),
    );
    for (const key of keys) {
      for (const r of db.prepare("SELECT DISTINCT issue_id FROM errors WHERE app_id=? AND user_key=?").all(app, key))
        affected.add(String(r.issue_id));
      for (const table of USER_TABLES) db.prepare(`DELETE FROM ${table} WHERE app_id=? AND user_key=?`).run(app, key);
    }
    db.prepare("DELETE FROM revenue_events WHERE app_id=? AND (app_user_id=? OR original_app_user_id=?)").run(app, user, user);
    db.prepare("DELETE FROM rc_aliases WHERE app_id=? AND rc_app_user_id=?").run(app, user);
    db.prepare("DELETE FROM users WHERE app_id=? AND user_id=?").run(app, user);
    db.prepare("DELETE FROM identities WHERE app_id=? AND user_id=?").run(app, user);
    for (const id of affected) {
      const last = db.prepare("SELECT * FROM errors WHERE app_id=? AND issue_id=? ORDER BY ts DESC LIMIT 1").get(app, id);
      if (!last) {
        db.prepare("DELETE FROM issues WHERE app_id=? AND id=?").run(app, id);
        continue;
      }
      db.prepare(
        `UPDATE issues SET (count,fatal_count,first_seen,last_seen) =
        (SELECT count(*),sum(fatal),min(ts),max(ts) FROM errors WHERE issue_id=?),
        type=?,message=?,culprit=NULL,last_release=?,first_release=(SELECT app_version FROM errors WHERE issue_id=? ORDER BY ts LIMIT 1)
        WHERE app_id=? AND id=?`,
      ).run(id, last.type!, last.message!, last.app_version!, id, app, id);
    }
  });
}

/** The tables that grow with an app's use. Rows that point to another table come before the rows they point to. */
const APP_TABLES = ["symbolications", ...USER_TABLES, "users", "identities"];

/** Rows deleted before other requests get their turn. */
const CHUNK = 5_000;

/**
 * Deletes an app with everything that belongs to it. SQLite could do it all from the last statement, but a large app
 * would then stop the server for seconds. That statement still deletes the smaller tables and what arrived meanwhile.
 */
export const eraseApp = Effect.fn("eraseApp")(function* (db: DB, app: string) {
  for (const table of APP_TABLES) {
    const chunk = db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE app_id = ? LIMIT ${CHUNK})`);
    while (Number(chunk.run(app).changes) === CHUNK) yield* Effect.yieldNow;
  }
  // Each monitor takes its history with it, which may be a few thousand rows.
  for (const { id } of db.prepare("SELECT id FROM monitors WHERE app_id = ?").all(app) as { id: string }[]) {
    db.prepare("DELETE FROM monitors WHERE id = ?").run(id);
    yield* Effect.yieldNow;
  }
  for (const _ of eraseBackendTraces(db, app)) yield* Effect.yieldNow;
  for (const _ of eraseBackendLogs(db, app)) yield* Effect.yieldNow;
  db.prepare("DELETE FROM apps WHERE id = ?").run(app);
});
