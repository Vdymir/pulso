// Tables of the rollout policies. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const OTA_POLICY_SCHEMA = `
-- What Pulso may do by itself in each channel. A channel without a row is manual. revision grows with every approval and
-- revocation. settings_id names the thresholds that were approved: with others, the approval does not count.
CREATE TABLE IF NOT EXISTS ota_policies (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('manual', 'auto_pause')),
  revision INTEGER NOT NULL,
  settings_id TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  revoked_by TEXT,
  revoked_at INTEGER,
  PRIMARY KEY (app_id, channel)
);

-- What a policy decided about a rollout after each check, with the figures behind it. The key makes a decision happen
-- once, whatever is repeated.
CREATE TABLE IF NOT EXISTS ota_policy_decisions (
  id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL,
  update_id TEXT NOT NULL,
  rollout_revision INTEGER NOT NULL,
  policy_revision INTEGER NOT NULL,
  check_number INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('paused', 'kept')),
  recommendation TEXT NOT NULL,
  reasons TEXT NOT NULL,
  facts TEXT NOT NULL,
  decided_at INTEGER NOT NULL,
  UNIQUE (app_id, update_id, rollout_revision, policy_revision, check_number),
  FOREIGN KEY (app_id, update_id) REFERENCES ota_updates(app_id, id) ON DELETE CASCADE
);
-- An update is paused by a policy once at most. Whoever resumes it has decided.
CREATE UNIQUE INDEX IF NOT EXISTS ota_policy_decisions_paused ON ota_policy_decisions(app_id, update_id)
  WHERE outcome = 'paused';
`;
