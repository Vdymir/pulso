// Tables of the incidents of monitored services, their maintenance and what was told about them. openDb (db.ts) runs it
// on every start, so each statement must be safe to repeat.

export const SERVICE_INCIDENT_SCHEMA = `
-- An outage of one monitor: from the first failure of the streak that confirmed it until the first success of the one
-- that ended it. Names are the ones that it had, because the monitor can be renamed or deleted later. started_exact is 0
-- when the first failure was not kept, and it began at started_at or before. up_ms and unobserved_ms are the parts of
-- that time when the service was up between two falls, and when nobody looked. pending_ms is time that nobody looked after
-- the last failure: it counts once the incident is known to have gone on. reasons counts the failures, as JSON.
CREATE TABLE IF NOT EXISTS service_incidents (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
  service_id TEXT REFERENCES services(id) ON DELETE SET NULL,
  service TEXT NOT NULL,
  environment TEXT NOT NULL,
  monitor TEXT NOT NULL,
  target INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  started_exact INTEGER NOT NULL,
  detected_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  last_failure_at INTEGER NOT NULL,
  first_reason TEXT,
  first_status INTEGER,
  last_reason TEXT,
  last_status INTEGER,
  failures INTEGER NOT NULL,
  reasons TEXT NOT NULL,
  in_maintenance INTEGER NOT NULL,
  reopened INTEGER NOT NULL DEFAULT 0,
  up_ms INTEGER NOT NULL DEFAULT 0,
  unobserved_ms INTEGER NOT NULL DEFAULT 0,
  pending_ms INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER,
  end_reason TEXT CHECK (end_reason IN ('recovered', 'paused', 'target_changed', 'deleted', 'unobserved')),
  acknowledged_at INTEGER,
  acknowledged_by TEXT,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
-- Whatever writes here, a monitor never has two open incidents.
CREATE UNIQUE INDEX IF NOT EXISTS service_incidents_open ON service_incidents(monitor_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS service_incidents_app ON service_incidents(app_id, started_at);
CREATE INDEX IF NOT EXISTS service_incidents_monitor ON service_incidents(monitor_id, started_at);
CREATE INDEX IF NOT EXISTS service_incidents_service ON service_incidents(service_id);

-- What happened during an incident. details is JSON with closed lists and times, or the text of a note.
CREATE TABLE IF NOT EXISTS service_incident_events (
  id INTEGER PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES service_incidents(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS service_incident_events_incident ON service_incident_events(incident_id, id);

-- Planned work on a service with all its monitors, or on one monitor. Checks go on and nobody is notified.
CREATE TABLE IF NOT EXISTS maintenance_windows (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  service_id TEXT REFERENCES services(id) ON DELETE CASCADE,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE CASCADE,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  CHECK ((service_id IS NULL) <> (monitor_id IS NULL)),
  CHECK (ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS maintenance_windows_app ON maintenance_windows(app_id, ends_at);
CREATE INDEX IF NOT EXISTS maintenance_windows_service ON maintenance_windows(service_id, ends_at);
CREATE INDEX IF NOT EXISTS maintenance_windows_monitor ON maintenance_windows(monitor_id, ends_at);

-- What each destination of a rule was told last about an incident. key is the delivery that nobody saw finish yet. heard
-- is 1 once a notice that it was down arrived: without one, its end is not told either. done is 1 with nothing left to say.
CREATE TABLE IF NOT EXISTS service_incident_notices (
  incident_id TEXT NOT NULL REFERENCES service_incidents(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('down', 'recovered', 'ended')),
  key TEXT,
  heard INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  downs INTEGER NOT NULL,
  reminders INTEGER NOT NULL DEFAULT 0,
  down_at INTEGER NOT NULL,
  told_at INTEGER NOT NULL,
  PRIMARY KEY (incident_id, rule_id, destination)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS service_incident_notices_rule ON service_incident_notices(rule_id, destination, done);

-- Which warnings about each certificate were sent. mark is the days that were left, or what is wrong with it.
CREATE TABLE IF NOT EXISTS certificate_notices (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  certificate TEXT NOT NULL,
  mark TEXT NOT NULL,
  told_at INTEGER NOT NULL,
  PRIMARY KEY (monitor_id, rule_id, destination, certificate, mark)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS certificate_notices_rule ON certificate_notices(rule_id);
`;
