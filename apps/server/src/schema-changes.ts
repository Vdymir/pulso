// What a database created by an earlier version needs to reach the schema of schema.ts. openDb (db.ts) applies it.
import { CONTEXT_COLUMNS, CONTEXT_TABLES } from "./execution-context.ts";

/** Indexes that a wider one in SCHEMA replaced. Keeping both would make every write pay for the old one. */
export const REPLACED_INDEXES = `
DROP INDEX IF EXISTS events_app_name_ts;
DROP INDEX IF EXISTS sessions_user_latest;
DROP INDEX IF EXISTS events_anon;
DROP INDEX IF EXISTS sessions_anon;
`;

/**
 * Data migrations that are safe to run on every start. RevenueCat webhooks used to be stored whole,
 * including subscriber attributes (email, phone, name) that Pulso never reads.
 */
export const MIGRATIONS = `
UPDATE revenue_events SET raw = json_remove(raw, '$.event.subscriber_attributes')
WHERE json_valid(raw) AND json_type(raw, '$.event.subscriber_attributes') IS NOT NULL;
`;

/** Columns added after a table first shipped. `CREATE TABLE IF NOT EXISTS` leaves older databases without them. */
export const ADDED_COLUMNS: [table: string, column: string, type: string][] = [
  // JSON list of modules (modules.ts), or NULL for all of them.
  ["apps", "modules", "TEXT"],
  ["sdk_health", "dropped_props", "INTEGER NOT NULL DEFAULT 0"],
  ["perf", "trace_id", "TEXT"],
  ["perf", "span_id", "TEXT"],
  ["perf", "parent_span_id", "TEXT"],
  ["perf", "status", "TEXT"],
  ["perf", "propagated", "INTEGER"],
  ...CONTEXT_TABLES.flatMap((table) => CONTEXT_COLUMNS.map((column): [string, string, string] => [table, column, "TEXT"])),
  ["alert_rules", "metric", "TEXT"],
  ["alert_rules", "event_name", "TEXT"],
  ["alert_rules", "condition", "TEXT"],
  ["alert_rules", "min_baseline", "REAL"],
  ["alert_rules", "min_action", "TEXT"],
  ["alert_rules", "service_settings", "TEXT"],
  ["monitors", "streak_since", "INTEGER"],
  // Only while "logs" is one of its signals, which is never by itself.
  ["backend_credentials", "log_level", "TEXT NOT NULL DEFAULT 'warn'"],
  ["backend_credentials", "log_text", "TEXT NOT NULL DEFAULT 'template'"],
  // Deleting a digest drops its deliveries, as deleting a rule does.
  ["alert_deliveries", "digest_id", "TEXT REFERENCES alert_digests(id) ON DELETE CASCADE"],
];
export const INDEXES_ON_ADDED_COLUMNS = `
CREATE INDEX IF NOT EXISTS alert_deliveries_digest ON alert_deliveries(digest_id) WHERE digest_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS perf_app_trace ON perf(app_id, trace_id) WHERE trace_id IS NOT NULL;
`;
