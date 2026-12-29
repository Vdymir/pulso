// Tables of the logs that backends send with OTLP, in the file of the telemetry (telemetry-file.ts). It runs on every start, so
// each statement must be safe to repeat. Only the backend-log-*.ts files read or write them.

export const BACKEND_LOG_SCHEMA = `
-- Each service and environment that sent logs. logs and bytes are what it has now, so that nobody has to count them.
CREATE TABLE IF NOT EXISTS backend_log_sources (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL,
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
  credential_id TEXT NOT NULL,
  hash BLOB NOT NULL,
  done INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (credential_id, hash)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS backend_log_requests_at ON backend_log_requests(at);

-- Traces of people whose data was erased, as hashes, while late logs of them may still come.
CREATE TABLE IF NOT EXISTS backend_log_erased (
  app_id TEXT NOT NULL,
  trace_hash BLOB NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (app_id, trace_hash)
) WITHOUT ROWID;
`;
