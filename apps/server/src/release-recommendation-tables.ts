// Tables of the release recommendations. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const RECOMMENDATION_SCHEMA = `
-- What each app asks of a release. Without a row it uses the defaults of release-recommendation-schemas.ts.
CREATE TABLE IF NOT EXISTS recommendation_settings (
  app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  settings TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Outages and other events outside the app that somebody wrote down. Pulso does not find them by itself. ended_at is
-- NULL while one goes on, and platform is NULL when it reaches them all.
CREATE TABLE IF NOT EXISTS external_incidents (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  platform TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS external_incidents_app ON external_incidents(app_id, started_at);
`;
