// Tables of Expo OTA updates. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const OTA_SCHEMA = `
-- Apps without a row, or with enabled = 0, serve no updates.
CREATE TABLE IF NOT EXISTS ota_settings (
  app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Public code signing certificates, by the key ID that the app was built with. Private keys never reach the server.
CREATE TABLE IF NOT EXISTS ota_certificates (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  key_id TEXT NOT NULL,
  certificate TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key_id)
);

-- Files stored in the OTA directory, by base64url SHA-256. Only the ones of a published update are public.
CREATE TABLE IF NOT EXISTS ota_assets (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  published INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, hash)
);

-- Published updates. manifest is the signed text and must never change by a byte. created_at is the manifest's
-- createdAt, by which clients pick the newest update.
CREATE TABLE IF NOT EXISTS ota_updates (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  channel TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  runtime_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  manifest TEXT NOT NULL,
  message TEXT,
  rollback_of TEXT,
  PRIMARY KEY (app_id, id)
);
-- Two updates of the same audience can never tie for the newest.
CREATE UNIQUE INDEX IF NOT EXISTS ota_updates_latest ON ota_updates(app_id, channel, platform, runtime_version, created_at);
-- Lists an app's updates, newest first by rowid.
CREATE INDEX IF NOT EXISTS ota_updates_app ON ota_updates(app_id);

-- Gradual rollouts. An update without a row is for everyone. revision grows with every change, to refuse stale ones.
CREATE TABLE IF NOT EXISTS ota_rollouts (
  app_id TEXT NOT NULL,
  update_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'cancelled', 'superseded')),
  percentage INTEGER NOT NULL CHECK (percentage BETWEEN 1 AND 100),
  revision INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, update_id),
  FOREIGN KEY (app_id, update_id) REFERENCES ota_updates(app_id, id) ON DELETE CASCADE
);
`;
