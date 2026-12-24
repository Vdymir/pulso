import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

/**
 * Almacenamiento: SQLite embebido (node:sqlite, sin dependencias nativas) para empezar.
 * Todo el SQL está aquí y en metrics.ts: al crecer, se migra a Postgres (o ClickHouse para
 * los eventos) sin tocar el SDK ni el dashboard.
 */
export type DB = DatabaseSync;

/** Path of the SQLite file: DATABASE_PATH, or pulso.db next to the server's package. */
export const databasePath = (env: Record<string, string | undefined>): string =>
  env.DATABASE_PATH ?? fileURLToPath(new URL("../pulso.db", import.meta.url));

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
-- Overwrite deleted rows so erased and expired data does not linger in free pages of the file.
PRAGMA secure_delete = ON;

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  public_key TEXT NOT NULL UNIQUE,
  rc_webhook_auth TEXT NOT NULL,
  rc_signing_secret TEXT,
  created_at INTEGER NOT NULL
);

-- Analítica: track y screen.
CREATE TABLE IF NOT EXISTS sdk_health (
 app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
 name TEXT, version TEXT, language TEXT, platform TEXT, compatibility TEXT, last_seen INTEGER,
 accepted INTEGER, rejected INTEGER, batches INTEGER, total_ms REAL,
 PRIMARY KEY(app_id,name,version,platform)
);

CREATE TABLE IF NOT EXISTS source_maps (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  release TEXT NOT NULL, platform TEXT NOT NULL, file TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(app_id,release,platform,file)
);

-- Native debug files: R8 mappings per exact Android build (key = release + build), dSYM slices per Mach-O UUID.
CREATE TABLE IF NOT EXISTS debug_files (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('r8', 'dsym', 'elf')),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  release TEXT, build TEXT, uuid TEXT, arch TEXT, text_vmaddr TEXT, map_id TEXT,
  size INTEGER NOT NULL, sha256 TEXT NOT NULL, uploaded_at INTEGER NOT NULL,
  payload BLOB NOT NULL,
  UNIQUE (app_id, kind, key)
);
CREATE INDEX IF NOT EXISTS debug_files_uuid ON debug_files(app_id, kind, uuid);
CREATE INDEX IF NOT EXISTS debug_files_build ON debug_files(app_id, kind, release, build);

-- Resolved native stacks, so each error runs the toolchain once. Cleared when the app's debug files change,
-- and erased with the error by retention and user erasure.
CREATE TABLE IF NOT EXISTS symbolications (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  error_id TEXT NOT NULL REFERENCES errors(id) ON DELETE CASCADE,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, error_id)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  ts INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  session_id TEXT,
  user_key TEXT,
  user_id TEXT,
  anonymous_id TEXT,
  platform TEXT,
  app_version TEXT,
  props TEXT
);
CREATE INDEX IF NOT EXISTS events_received ON events(app_id,received_at);
CREATE INDEX IF NOT EXISTS events_app_ts ON events(app_id, ts);
-- user_key is in the index so that counting the users of every event name does not read the table.
CREATE INDEX IF NOT EXISTS events_app_name_ts_user ON events(app_id, kind, name, ts, user_key);
-- A user's events: timelines, exports, erasure, and moving an anonymous user's rows when they sign in.
CREATE INDEX IF NOT EXISTS events_app_user ON events(app_id, user_key, ts);
-- Session path exploration reads whole sessions in order.
CREATE INDEX IF NOT EXISTS events_app_session ON events(app_id, session_id, ts);

CREATE TABLE IF NOT EXISTS sessions (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  user_key TEXT,
  user_id TEXT,
  anonymous_id TEXT,
  platform TEXT,
  app_version TEXT,
  started_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  crashed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, id)
);
CREATE INDEX IF NOT EXISTS sessions_app_started ON sessions(app_id, started_at);
-- A user's sessions, latest first: which buyers use the app, and on which platform.
CREATE INDEX IF NOT EXISTS sessions_app_user ON sessions(app_id, user_key, last_seen DESC);

CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  culprit TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  fatal_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  first_release TEXT,
  last_release TEXT,
  UNIQUE (app_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS errors (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT,
  fatal INTEGER NOT NULL,
  handled INTEGER NOT NULL,
  session_id TEXT,
  user_key TEXT,
  platform TEXT,
  app_version TEXT,
  tags TEXT,
  extra TEXT,
  breadcrumbs TEXT,
  device TEXT
);
CREATE INDEX IF NOT EXISTS errors_issue_ts ON errors(issue_id, ts);
CREATE INDEX IF NOT EXISTS errors_app_ts ON errors(app_id, ts);
CREATE INDEX IF NOT EXISTS errors_app_user ON errors(app_id, user_key, ts);

CREATE TABLE IF NOT EXISTS perf (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  name TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT NOT NULL,
  session_id TEXT,
  user_key TEXT,
  platform TEXT,
  app_version TEXT,
  attrs TEXT,
  trace_id TEXT,
  span_id TEXT,
  parent_span_id TEXT,
  status TEXT
);
CREATE INDEX IF NOT EXISTS perf_app_name_ts ON perf(app_id, name, ts);

-- Perfiles (identify) y unión anónimo → usuario.
CREATE TABLE IF NOT EXISTS users (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  traits TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (app_id, user_id)
);
CREATE TABLE IF NOT EXISTS identities (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  anonymous_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, anonymous_id)
);
-- appUserID de RevenueCat → user_key de Pulso.
CREATE TABLE IF NOT EXISTS rc_aliases (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  rc_app_user_id TEXT NOT NULL,
  user_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, rc_app_user_id)
);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  email TEXT,
  screenshot TEXT,
  user_key TEXT,
  session_id TEXT,
  platform TEXT,
  app_version TEXT,
  metadata TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_app_created ON feedback(app_id, created_at);

CREATE TABLE IF NOT EXISTS flags (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  default_value TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  rules TEXT NOT NULL DEFAULT '[]',
  rollout TEXT,
  description TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key)
);

-- Saved reports (customizable dashboards). Private reports are visible only to owner_id, a principal ID.
-- definition is JSON: the date range, filters and ordered widgets. revision guards against lost updates.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
  owner_id TEXT NOT NULL,
  owner_name TEXT,
  definition TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS reports_app_owner ON reports(app_id, visibility, owner_id);

-- Webhooks de RevenueCat (idempotentes por id de evento).
CREATE TABLE IF NOT EXISTS revenue_events (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  app_user_id TEXT,
  original_app_user_id TEXT,
  user_key TEXT,
  product_id TEXT,
  period_type TEXT,
  store TEXT,
  environment TEXT,
  price_usd REAL,
  price_local REAL,
  currency TEXT,
  tax_pct REAL,
  commission_pct REAL,
  ts INTEGER NOT NULL,
  purchased_at INTEGER,
  expiration_at INTEGER,
  transaction_id TEXT,
  original_transaction_id TEXT,
  is_trial_conversion INTEGER,
  cancel_reason TEXT,
  expiration_reason TEXT,
  country TEXT,
  raw TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS revenue_app_ts ON revenue_events(app_id, ts);
CREATE INDEX IF NOT EXISTS revenue_app_user ON revenue_events(app_id, app_user_id);
-- Errors look up the purchases of the user they happened to.
CREATE INDEX IF NOT EXISTS revenue_app_user_ts ON revenue_events(app_id, user_key, ts);

-- Privacy settings per app. No row means the defaults: scrubbing on, nothing expires.
CREATE TABLE IF NOT EXISTS app_privacy (
  app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  scrub INTEGER NOT NULL DEFAULT 1,
  scrub_keys TEXT NOT NULL DEFAULT '[]',
  analytics_days INTEGER,
  errors_days INTEGER,
  feedback_days INTEGER,
  screenshot_days INTEGER,
  revenue_days INTEGER,
  updated_at INTEGER NOT NULL,
  last_sweep_at INTEGER
);
-- Events per minute per app. NULL follows the server's default and 0 means no limit.
CREATE TABLE IF NOT EXISTS ingest_limits (
  app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  events_per_minute INTEGER,
  throttled INTEGER NOT NULL DEFAULT 0,
  last_throttled_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_app_seen ON sessions(app_id, last_seen);
CREATE INDEX IF NOT EXISTS perf_app_ts ON perf(app_id, ts);
CREATE INDEX IF NOT EXISTS perf_app_user ON perf(app_id, user_key);
-- Session timelines read one session at a time. events_app_session is shared with session path exploration.
CREATE INDEX IF NOT EXISTS events_app_session ON events(app_id, session_id, ts);
CREATE INDEX IF NOT EXISTS errors_app_session ON errors(app_id, session_id) WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS perf_app_session ON perf(app_id, session_id) WHERE session_id IS NOT NULL;

-- Who changed what. Never holds secrets; end-user IDs are pseudonymised. Kept for 365 days.
CREATE TABLE IF NOT EXISTS audit_log (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  app_id TEXT,
  actor_kind TEXT,
  actor_id TEXT,
  actor_name TEXT,
  via TEXT,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT,
  client TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS audit_action_at ON audit_log(action, at);

-- Small server facts that must survive restarts, such as when ADMIN_TOKEN was last used as a bearer.
CREATE TABLE IF NOT EXISTS server_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Dashboard access: members, sessions and API tokens. Secrets are stored only as hashes.
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  app_ids TEXT,
  password_hash TEXT,
  invite_hash TEXT UNIQUE,
  invite_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id_hash TEXT PRIMARY KEY,
  member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
  owner_hash TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_member ON auth_sessions(member_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  app_ids TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER
);

-- Outbound alert rules per app. Destinations are IDs of server-configured destinations, never URLs.
CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new_issue', 'regression', 'crash_free', 'metric')),
  destinations TEXT NOT NULL,
  fatal_only INTEGER NOT NULL DEFAULT 0,
  threshold REAL,
  window_hours INTEGER,
  min_sessions INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'ok',
  last_value REAL,
  last_evaluated_at INTEGER,
  last_fired_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Only metric rules use these.
  metric TEXT,
  event_name TEXT,
  condition TEXT,
  min_baseline REAL
);
CREATE INDEX IF NOT EXISTS alert_rules_app_kind ON alert_rules(app_id, kind);

-- Scheduled digests (see digests.ts). weekday (1 = Monday) is set for weekly ones. next_run_at is the next
-- time it is due, in epoch milliseconds, so scheduling survives restarts.
CREATE TABLE IF NOT EXISTS alert_digests (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  destinations TEXT NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly')),
  weekday INTEGER,
  hour INTEGER NOT NULL,
  time_zone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_digests_due ON alert_digests(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS alert_digests_app ON alert_digests(app_id, created_at);

-- Alert outbox: one row per notification and destination. dedup_key keeps one per issue, regression or breach.
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  rule_id TEXT REFERENCES alert_rules(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  kind TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  UNIQUE (destination, dedup_key)
);
CREATE INDEX IF NOT EXISTS alert_deliveries_due ON alert_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS alert_deliveries_app ON alert_deliveries(app_id, created_at);
CREATE INDEX IF NOT EXISTS alert_deliveries_rule ON alert_deliveries(rule_id, created_at);

-- Saved dynamic cohorts. Only the definition is stored: members are computed on read (see cohorts.ts).
CREATE TABLE IF NOT EXISTS cohorts (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS cohorts_app_name ON cohorts(app_id, name COLLATE NOCASE);

-- Saved experiments. definition is JSON: flag key, hypothesis, control, weighted variants, goal, window and
-- planned run. Results are computed on read from experiment_exposure events (see experiments.ts).
CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'running', 'stopped')),
  started_at INTEGER,
  stopped_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS experiments_app_name ON experiments(app_id, name COLLATE NOCASE);

-- Headless surveys (see surveys.ts). questions and targeting are JSON; questions are frozen once a survey leaves draft.
CREATE TABLE IF NOT EXISTS surveys (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'stopped')),
  questions TEXT NOT NULL,
  targeting TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  stopped_at INTEGER
);
-- Delivery reads only the app's active surveys.
CREATE INDEX IF NOT EXISTS surveys_app_status ON surveys(app_id, status, started_at);

-- One row per survey outcome sent by a client, idempotent by the client's ID. answers is JSON, only for completed.
-- user_key follows the events convention (user ID, or anon:<anonymous ID>) so erasure, export and linking find them.
CREATE TABLE IF NOT EXISTS survey_responses (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  survey_id TEXT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('shown', 'dismissed', 'completed')),
  answers TEXT,
  ts INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  user_key TEXT,
  user_id TEXT,
  anonymous_id TEXT,
  session_id TEXT,
  platform TEXT,
  app_version TEXT
);
-- Delivery excludes what an identity completed or dismissed; erasure, export and identity linking read by user_key.
CREATE INDEX IF NOT EXISTS survey_responses_user ON survey_responses(app_id, user_key, kind, survey_id);
-- Results and text answer pages, newest first. Also serves the cascade when a survey is deleted.
CREATE INDEX IF NOT EXISTS survey_responses_survey ON survey_responses(survey_id, kind, ts, id);
-- Retention deletes by time, like events.
CREATE INDEX IF NOT EXISTS survey_responses_app_ts ON survey_responses(app_id, ts);
`;

/** Indexes that a wider one in SCHEMA replaced. Keeping both would make every write pay for the old one. */
const REPLACED_INDEXES = `
DROP INDEX IF EXISTS events_app_name_ts;
DROP INDEX IF EXISTS sessions_user_latest;
DROP INDEX IF EXISTS events_anon;
DROP INDEX IF EXISTS sessions_anon;
`;

/**
 * Data migrations that are safe to run on every start. RevenueCat webhooks used to be stored whole,
 * including subscriber attributes (email, phone, name) that Pulso never reads.
 */
const MIGRATIONS = `
UPDATE revenue_events SET raw = json_remove(raw, '$.event.subscriber_attributes')
WHERE json_valid(raw) AND json_type(raw, '$.event.subscriber_attributes') IS NOT NULL;
`;

/** Columns added after a table first shipped. `CREATE TABLE IF NOT EXISTS` leaves older databases without them. */
const ADDED_COLUMNS: [table: string, column: string, type: string][] = [
  ["sdk_health", "dropped_props", "INTEGER NOT NULL DEFAULT 0"],
  ["perf", "trace_id", "TEXT"],
  ["perf", "span_id", "TEXT"],
  ["perf", "parent_span_id", "TEXT"],
  ["perf", "status", "TEXT"],
  ["alert_rules", "metric", "TEXT"],
  ["alert_rules", "event_name", "TEXT"],
  ["alert_rules", "condition", "TEXT"],
  ["alert_rules", "min_baseline", "REAL"],
  // Deleting a digest drops its deliveries, as deleting a rule does.
  ["alert_deliveries", "digest_id", "TEXT REFERENCES alert_digests(id) ON DELETE CASCADE"],
];
const INDEXES_ON_ADDED_COLUMNS = `
CREATE INDEX IF NOT EXISTS alert_deliveries_digest ON alert_deliveries(digest_id) WHERE digest_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS perf_app_trace ON perf(app_id, trace_id) WHERE trace_id IS NOT NULL;
`;

/**
 * Widens the debug_files kind check for ELF files. SQLite cannot change a CHECK constraint, so a database
 * created before them gets the table rebuilt once, with its rows and indexes.
 */
const allowElfDebugFiles = (db: DB) => {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'debug_files'").get() as
    { sql: string } | undefined;
  if (!table || table.sql.includes("'elf'")) return;
  const columns =
    "id, app_id, kind, key, name, release, build, uuid, arch, text_vmaddr, map_id, size, sha256, uploaded_at, payload";
  tx(db, () => {
    db.exec(table.sql.replace("debug_files", "debug_files_elf").replace("IN ('r8', 'dsym')", "IN ('r8', 'dsym', 'elf')"));
    db.exec(`INSERT INTO debug_files_elf (${columns}) SELECT ${columns} FROM debug_files`);
    db.exec("DROP TABLE debug_files");
    db.exec("ALTER TABLE debug_files_elf RENAME TO debug_files");
    db.exec(`CREATE INDEX IF NOT EXISTS debug_files_uuid ON debug_files(app_id, kind, uuid);
CREATE INDEX IF NOT EXISTS debug_files_build ON debug_files(app_id, kind, release, build);`);
  });
};

/**
 * Widens the alert_rules kind check for metric rules, rebuilding the table like `allowElfDebugFiles`.
 * alert_deliveries references alert_rules with ON DELETE CASCADE, so foreign keys must be off while the old
 * table is dropped or every delivery would go with it. The pragma does nothing inside a transaction, hence
 * the order. New columns are added afterwards through ADDED_COLUMNS.
 */
const allowMetricRules = (db: DB) => {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alert_rules'").get() as
    { sql: string } | undefined;
  if (!table || table.sql.includes("'metric'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    tx(db, () => {
      db.exec(table.sql.replace("alert_rules", "alert_rules_metric").replace("'crash_free')", "'crash_free', 'metric')"));
      db.exec("INSERT INTO alert_rules_metric SELECT * FROM alert_rules");
      db.exec("DROP TABLE alert_rules");
      db.exec("ALTER TABLE alert_rules_metric RENAME TO alert_rules");
      db.exec("CREATE INDEX IF NOT EXISTS alert_rules_app_kind ON alert_rules(app_id, kind)");
      if (db.prepare("PRAGMA foreign_key_check(alert_deliveries)").all().length > 0)
        throw new Error("Rebuilding alert_rules would break alert_deliveries");
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
};

/**
 * How long a connection waits for a lock instead of failing at once. Query workers only read, but SQLite takes the
 * write lock for a few milliseconds while they open, read or close the database.
 */
const BUSY_TIMEOUT = "PRAGMA busy_timeout = 5000";

export const openDb = (path: string): DB => {
  const db = new DatabaseSync(path);
  db.exec(BUSY_TIMEOUT);
  db.exec(SCHEMA);
  db.exec(REPLACED_INDEXES);
  allowElfDebugFiles(db);
  allowMetricRules(db);
  for (const [table, column, type] of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.exec(INDEXES_ON_ADDED_COLUMNS);
  db.exec(MIGRATIONS);
  return db;
};

/** A second connection to a database that `openDb` already prepared. */
export const openReadOnly = (path: string): DB => {
  const db = new DatabaseSync(path);
  // Not `readOnly: true`: SQLite cannot open a WAL database that way while its -shm file does not exist.
  db.exec(`PRAGMA query_only = ON; ${BUSY_TIMEOUT}`);
  return db;
};

const transaction = <T>(db: DB, begin: string, fn: () => T): T => {
  db.exec(begin);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
};

/**
 * Runs `fn` in a transaction that writes, and rolls it back when it throws. It takes the write lock first, because
 * SQLite does not wait for it in a transaction that has already read.
 */
export const tx = <T>(db: DB, fn: () => T): T => transaction(db, "BEGIN IMMEDIATE", fn);

/** Runs queries that must all see the same moment. It takes no write lock, so query workers can use it. */
export const snapshot = <T>(db: DB, fn: () => T): T => transaction(db, "BEGIN", fn);

export const json = (value: unknown): string | null => (value === undefined || value === null ? null : JSON.stringify(value));

export const parse = <T = unknown>(text: unknown): T | null => {
  if (typeof text !== "string" || text === "") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};
