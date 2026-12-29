// Tables of what backends send with OTLP. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.
// The spans of the apps are in `perf`, which these never touch.

export const BACKEND_TRACE_SCHEMA = `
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

-- Each service and environment that sent spans, by the names that they carry. It is not one of "services", which people add.
-- spans and bytes are what it has in backend_spans now, so that nobody has to count them.
CREATE TABLE IF NOT EXISTS backend_sources (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  service TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  spans INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  UNIQUE (app_id, environment, service)
);

-- The names of the spans of a source, once each.
CREATE TABLE IF NOT EXISTS backend_operations (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES backend_sources(id) ON DELETE CASCADE,
  kind INTEGER NOT NULL,
  name TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  UNIQUE (source_id, kind, name)
);

-- Spans, in the order that they came, which is also the one in which they expire. Without foreign keys, because checking
-- them would cost more than the rest: whoever deletes a source deletes its spans first. entry marks where a trace enters
-- a service. weight is how many spans this one stands for, when its sampler said it.
CREATE TABLE IF NOT EXISTS backend_spans (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL,
  operation_id INTEGER NOT NULL,
  trace_id BLOB NOT NULL,
  span_id BLOB NOT NULL,
  parent_id BLOB,
  start_us INTEGER NOT NULL,
  duration_us INTEGER NOT NULL,
  error INTEGER NOT NULL,
  entry INTEGER NOT NULL,
  weight REAL,
  version TEXT,
  attributes TEXT,
  received_at INTEGER NOT NULL
);
-- A span that is sent again is the same one. The first bytes are random, so a trace is together and the index is short.
CREATE UNIQUE INDEX IF NOT EXISTS backend_spans_trace ON backend_spans(trace_id, span_id, source_id);
-- Lists and percentiles read only this index.
CREATE INDEX IF NOT EXISTS backend_spans_entry
  ON backend_spans(source_id, start_us, operation_id, duration_us, error, weight) WHERE entry = 1;
`;
