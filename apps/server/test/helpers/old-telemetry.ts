// A main database as the versions before the file of the telemetry left it, with the spans and the logs inside.
import { type DB, tx } from "../../src/db.ts";

const TABLES = `
CREATE TABLE backend_sources (id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  environment TEXT NOT NULL, service TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  spans INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, UNIQUE (app_id, environment, service));
CREATE TABLE backend_operations (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES backend_sources(id) ON DELETE CASCADE,
  kind INTEGER NOT NULL, name TEXT NOT NULL, last_seen INTEGER NOT NULL, UNIQUE (source_id, kind, name));
CREATE TABLE backend_spans (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, operation_id INTEGER NOT NULL, trace_id BLOB NOT NULL,
  span_id BLOB NOT NULL, parent_id BLOB, start_us INTEGER NOT NULL, duration_us INTEGER NOT NULL, error INTEGER NOT NULL,
  entry INTEGER NOT NULL, weight REAL, version TEXT, attributes TEXT, received_at INTEGER NOT NULL);
CREATE UNIQUE INDEX backend_spans_trace ON backend_spans(trace_id, span_id, source_id);
CREATE TABLE backend_log_sources (id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  environment TEXT NOT NULL, service TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  logs INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, UNIQUE (app_id, environment, service));
CREATE TABLE backend_log_groups (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES backend_log_sources(id) ON DELETE CASCADE,
  text TEXT NOT NULL, logger TEXT NOT NULL, event TEXT NOT NULL, error_type TEXT NOT NULL, last_seen INTEGER NOT NULL,
  UNIQUE (source_id, text, logger, event, error_type));
CREATE TABLE backend_logs (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, group_id INTEGER NOT NULL, time_us INTEGER NOT NULL,
  time_from INTEGER NOT NULL, severity INTEGER NOT NULL, trace_id BLOB, span_id BLOB, version TEXT, text TEXT, received_at INTEGER NOT NULL);
CREATE TABLE backend_log_requests (credential_id TEXT NOT NULL REFERENCES backend_credentials(id) ON DELETE CASCADE, hash BLOB NOT NULL,
  done INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (credential_id, hash)) WITHOUT ROWID;
CREATE TABLE backend_log_erased (app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, trace_hash BLOB NOT NULL,
  at INTEGER NOT NULL, PRIMARY KEY (app_id, trace_hash)) WITHOUT ROWID;`;
/** Each one after the ones that it refers to. */
export const OLD_TABLES = [
  "backend_sources",
  "backend_operations",
  "backend_spans",
  "backend_log_sources",
  "backend_log_groups",
  "backend_logs",
  "backend_log_requests",
  "backend_log_erased",
];
export const rowsOf = (db: DB) => Object.fromEntries(OLD_TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()]));

/** Puts what the file of the telemetry has where the earlier versions had it. */
export const makeOld = (main: DB, telemetry: DB) => {
  main.exec(TABLES);
  tx(main, () => {
    for (const table of OLD_TABLES)
      for (const row of telemetry.prepare(`SELECT * FROM ${table}`).all()) {
        const columns = Object.keys(row);
        main
          .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row));
      }
    main.exec("DELETE FROM server_state WHERE key = 'telemetry_used'");
  });
};
