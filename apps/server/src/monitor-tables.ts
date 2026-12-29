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
-- last check that said something about the service, and state only changes after several of them in a row, the first of
-- them at streak_since.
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
  streak_since INTEGER,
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

-- Where the history of a monitor goes on after a restart. since is when it begins. target grows when what is asked
-- changes. The last check stands for the time from open_from until the next check, or until open_until without one.
CREATE TABLE IF NOT EXISTS monitor_watch (
  monitor_id TEXT PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  since INTEGER NOT NULL,
  target INTEGER NOT NULL DEFAULT 1,
  open_from INTEGER,
  open_until INTEGER,
  open_outcome TEXT
);

-- What the checks of an hour or a day of UTC add up to, for one target. reasons counts the checks that were not ok, as
-- JSON, and latency packs those that were (monitor-latency.ts). Time that is in no column was not observed.
CREATE TABLE IF NOT EXISTS monitor_history (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  hours INTEGER NOT NULL CHECK (hours IN (1, 24)),
  start INTEGER NOT NULL,
  target INTEGER NOT NULL,
  up_ms INTEGER NOT NULL,
  down_ms INTEGER NOT NULL,
  inconclusive_ms INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  reasons TEXT,
  latency BLOB,
  PRIMARY KEY (monitor_id, hours, start, target)
) WITHOUT ROWID;

-- What happened to a monitor: a new state, a pause, or an edit that changes how to read its history.
CREATE TABLE IF NOT EXISTS monitor_changes (
  id INTEGER PRIMARY KEY,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  details TEXT
);
CREATE INDEX IF NOT EXISTS monitor_changes_monitor ON monitor_changes(monitor_id, kind, id);

-- The last certificate that each monitor saw. problem is one of a closed list, and nothing written in the certificate is
-- kept but its dates and its hash. since is when Pulso first saw it. inspected_at is the last extra handshake.
CREATE TABLE IF NOT EXISTS monitor_certificates (
  monitor_id TEXT PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  problem TEXT,
  valid_from INTEGER,
  valid_to INTEGER,
  redirects INTEGER NOT NULL,
  fingerprint TEXT,
  since INTEGER NOT NULL,
  inspected_at INTEGER
);
`;
