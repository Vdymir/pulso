// Tables of the logs that backends send with OTLP. openDb (db.ts) runs it on every start, so each statement must be safe to
// repeat. Only the backend-log-*.ts files read or write them, so that they can move to another database. The credentials are
// in backend-trace-tables.ts.

export const BACKEND_LOG_SCHEMA = `
-- What came with each credential, by day of UTC. filtered counts the logs under the level of the credential, by theirs.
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

-- Each service and environment that sent logs. logs and bytes are what it has now, so that nobody has to count them.
CREATE TABLE IF NOT EXISTS backend_log_sources (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  service TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  logs INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  UNIQUE (app_id, environment, service)
);

-- What similar logs have in common, once: the text without its variable parts, the logger, the event and the type of the
-- error. Empty when there is none.
CREATE TABLE IF NOT EXISTS backend_log_groups (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES backend_log_sources(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  logger TEXT NOT NULL,
  event TEXT NOT NULL,
  error_type TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  UNIQUE (source_id, text, logger, event, error_type)
);

-- Logs, in the order that they came, which is also the one in which they expire. Without foreign keys, like the spans.
-- text is the cleaned message, only when the credential keeps it. time_from is 0 for the time of the log, 1 for the one when
-- something observed it, and 2 for the one when it arrived.
CREATE TABLE IF NOT EXISTS backend_logs (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  time_us INTEGER NOT NULL,
  time_from INTEGER NOT NULL,
  severity INTEGER NOT NULL,
  trace_id BLOB,
  span_id BLOB,
  version TEXT,
  text TEXT,
  received_at INTEGER NOT NULL
);
-- Pages go by time and then by id, which every index of SQLite ends with.
CREATE INDEX IF NOT EXISTS backend_logs_time ON backend_logs(source_id, time_us);
CREATE INDEX IF NOT EXISTS backend_logs_trace ON backend_logs(trace_id, time_us) WHERE trace_id IS NOT NULL;

-- Requests of the last hour, by a hash of their bytes, and how many of their logs are stored. A log has no ID, so this is what
-- tells a request that is sent again.
CREATE TABLE IF NOT EXISTS backend_log_requests (
  credential_id TEXT NOT NULL REFERENCES backend_credentials(id) ON DELETE CASCADE,
  hash BLOB NOT NULL,
  done INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (credential_id, hash)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS backend_log_requests_at ON backend_log_requests(at);

-- Traces of people whose data was erased, as hashes, while late logs of them may still come.
CREATE TABLE IF NOT EXISTS backend_log_erased (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  trace_hash BLOB NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (app_id, trace_hash)
) WITHOUT ROWID;
`;
