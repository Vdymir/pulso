// How much each file had at the end of each day, which is what tells how fast they grow. openDb (db.ts) runs it on every start.

export const STORAGE_SCHEMA = `
-- day is in UTC. The bytes are the ones in use, without the pages that SQLite keeps to use again. telemetry_bytes is null when
-- its file could not be read.
CREATE TABLE IF NOT EXISTS storage_days (
  day INTEGER PRIMARY KEY,
  database_bytes INTEGER NOT NULL,
  telemetry_bytes INTEGER
);
`;
