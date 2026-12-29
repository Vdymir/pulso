// Tables of the spans that backends send with OTLP, in the file of the telemetry (telemetry-file.ts). It runs on every start, so
// each statement must be safe to repeat. The spans of the apps are in `perf` of the main database, which these never touch.

export const BACKEND_TRACE_SCHEMA = `
-- Each service and environment that sent spans, by the names that they carry. It is not one of "services", which people add.
-- spans and bytes are what it has in backend_spans now, so that nobody has to count them.
CREATE TABLE IF NOT EXISTS backend_sources (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL,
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
