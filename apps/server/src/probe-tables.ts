// Tables of the external probes. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const PROBE_SCHEMA = `
-- A probe: pulso probe on another machine, which looks at this server from outside. It belongs to the server, not to an
-- app. token_hash is the SHA-256 of its credential, which only sends reports. The last four say what its last report did.
CREATE TABLE IF NOT EXISTS probes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  destinations TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  last_report_at INTEGER,
  every_ms INTEGER,
  stalled INTEGER NOT NULL DEFAULT 0,
  paused_until INTEGER,
  clock_offset_ms INTEGER
);

-- When a probe could not reach this server, by its own account. id comes from the probe, so that a report that is sent
-- twice counts once. Times are of the clock of this server. up_ms is the part in between when it did answer.
CREATE TABLE IF NOT EXISTS probe_outages (
  probe_id TEXT NOT NULL REFERENCES probes(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('down', 'stalled')),
  reason TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_failure_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  up_ms INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (probe_id, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS probe_outages_ended ON probe_outages(probe_id, ended_at);

-- What each destination has to hear about a probe that stopped reporting. A row stays until the probe reports again and
-- the destination knows it. sent_at is when it took the message of that stage.
CREATE TABLE IF NOT EXISTS probe_notices (
  probe_id TEXT NOT NULL REFERENCES probes(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('silent', 'back')),
  since INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  sent_at INTEGER,
  PRIMARY KEY (probe_id, destination)
) WITHOUT ROWID;
`;
