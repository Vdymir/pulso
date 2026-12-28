// The table of the fix attempts of an issue. openDb (db.ts) runs it on every start, so it must be safe to repeat.

export const ISSUE_FIX_SCHEMA = `
-- What clients reported about one attempt to fix an issue, as {"<fact>": {"value", "reportedAt"}} (see issue-fix.ts).
-- It goes away with its issue: by retention, when the person behind its last error is erased, or with the app.
CREATE TABLE IF NOT EXISTS issue_fixes (
  seq INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  facts TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (issue_id, id)
);
CREATE INDEX IF NOT EXISTS issue_fixes_app ON issue_fixes(app_id);
`;
