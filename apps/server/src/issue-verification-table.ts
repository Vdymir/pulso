// The table of what people corrected of a verification. openDb (db.ts) runs it on every start, so it must be safe to repeat.

export const ISSUE_FIX_REVIEW_SCHEMA = `
-- The flow that somebody chose for each platform and the issues that are not this one, as JSON. The verdict is never
-- stored: it is computed on each read (see issue-verification.ts). It goes away with its attempt.
CREATE TABLE IF NOT EXISTS issue_fix_reviews (
  issue_id TEXT NOT NULL,
  fix_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  flows TEXT NOT NULL,
  dismissed TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, fix_id),
  FOREIGN KEY (issue_id, fix_id) REFERENCES issue_fixes(issue_id, id) ON DELETE CASCADE
);
`;
