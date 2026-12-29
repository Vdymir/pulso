// The erasures that are not finished. A person and an app are erased from two files, a little at a time, so what a stop of the
// server left in the middle goes on at the next start (erasures.ts). openDb (db.ts) runs it on every start.

export const ERASURE_SCHEMA = `
-- user_id is null when it is a whole app. A row lasts as long as its erasure.
CREATE TABLE IF NOT EXISTS pending_erasures (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  user_id TEXT,
  at INTEGER NOT NULL
);
`;

/** The key of `server_state` that says that something was, at some time, in the file of the telemetry. */
export const TELEMETRY_USED = "telemetry_used";
