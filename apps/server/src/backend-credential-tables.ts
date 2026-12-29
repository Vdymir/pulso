// What the main database has of the telemetry of the backends: the credentials and what came with each one. The spans and the
// logs are in their own file (telemetry-file.ts). openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const BACKEND_CREDENTIAL_SCHEMA = `
-- What a backend sends its telemetry with. token_hash is the SHA-256 of its secret. After a replacement the one before
-- still works until old_until. signals is what it may write: only traces unless somebody chooses logs too,
-- which have two more columns in schema-changes.ts. Without a service it may write for any
-- of the environment.
CREATE TABLE IF NOT EXISTS backend_credentials (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  environment TEXT NOT NULL,
  service TEXT,
  signals TEXT NOT NULL DEFAULT '["traces"]',
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  old_hash TEXT,
  old_until INTEGER,
  old_used_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS backend_credentials_app ON backend_credentials(app_id);
CREATE INDEX IF NOT EXISTS backend_credentials_old ON backend_credentials(old_hash) WHERE old_hash IS NOT NULL;

-- What came with each credential, by day of UTC. rejected counts spans and refused counts requests, both by reason, as JSON.
CREATE TABLE IF NOT EXISTS backend_intake (
  credential_id TEXT NOT NULL REFERENCES backend_credentials(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  repeated INTEGER NOT NULL DEFAULT 0,
  rejected TEXT NOT NULL DEFAULT '{}',
  refused TEXT NOT NULL DEFAULT '{}',
  accepted_at INTEGER,
  problem_at INTEGER,
  PRIMARY KEY (credential_id, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS backend_intake_app ON backend_intake(app_id, day);

-- The same about the logs. filtered counts the logs under the level of the credential, by theirs.
CREATE TABLE IF NOT EXISTS backend_log_intake (
  credential_id TEXT NOT NULL REFERENCES backend_credentials(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  repeated INTEGER NOT NULL DEFAULT 0,
  rejected TEXT NOT NULL DEFAULT '{}',
  refused TEXT NOT NULL DEFAULT '{}',
  filtered TEXT NOT NULL DEFAULT '{}',
  accepted_at INTEGER,
  problem_at INTEGER,
  PRIMARY KEY (credential_id, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS backend_log_intake_app ON backend_log_intake(app_id, day);
`;
