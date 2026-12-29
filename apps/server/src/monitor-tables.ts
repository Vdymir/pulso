// Tables of the services and their monitors. openDb (db.ts) runs it on every start, so each statement must be safe to
// repeat.

export const MONITOR_SCHEMA = `
-- A backend service of an app in one environment. Its name is the service.name of its telemetry.
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (app_id, environment, name)
);

-- What to ask (settings, as JSON) and what is known. revision grows when what is asked changes, so that a check that
-- was already running does not count. claim and claimed_until belong to the check that runs now. conclusive_at is the
-- last check that said something about the service, and state only changes after several of them in a row.
CREATE TABLE IF NOT EXISTS monitors (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  settings TEXT NOT NULL,
  interval_seconds INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  next_check_at INTEGER NOT NULL,
  started_at INTEGER,
  claim TEXT,
  claimed_until INTEGER,
  state TEXT NOT NULL DEFAULT 'unknown' CHECK (state IN ('unknown', 'up', 'down')),
  state_since INTEGER,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  conclusive_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (service_id, name)
);
CREATE INDEX IF NOT EXISTS monitors_app ON monitors(app_id);
CREATE INDEX IF NOT EXISTS monitors_due ON monitors(next_check_at) WHERE paused = 0;

-- The last few results of each monitor. reason is one of a closed list, never the text of an error.
CREATE TABLE IF NOT EXISTS monitor_results (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'failed', 'inconclusive')),
  reason TEXT,
  status INTEGER,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS monitor_results_monitor ON monitor_results(monitor_id, id);
`;
