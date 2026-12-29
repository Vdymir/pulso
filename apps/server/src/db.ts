import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { BACKEND_CREDENTIAL_SCHEMA } from "./backend-credential-tables.ts";
import { ERASURE_SCHEMA } from "./erasure-tables.ts";
import { ISSUE_FIX_SCHEMA } from "./issue-fix-table.ts";
import { ISSUE_FIX_REVIEW_SCHEMA } from "./issue-verification-table.ts";
import { MONITOR_SCHEMA } from "./monitor-tables.ts";
import { OTA_POLICY_SCHEMA } from "./ota-policy-tables.ts";
import { OTA_SCHEMA } from "./ota-schema.ts";
import { PROBE_SCHEMA } from "./probe-tables.ts";
import { REGISTRY_SCHEMA } from "./registry-schema.ts";
import { RECOMMENDATION_SCHEMA } from "./release-recommendation-tables.ts";
import { ADDED_COLUMNS, INDEXES_ON_ADDED_COLUMNS, MIGRATIONS, REPLACED_INDEXES } from "./schema-changes.ts";
import { SCHEMA } from "./schema.ts";
import { SERVICE_INCIDENT_SCHEMA } from "./service-incident-tables.ts";
import { SERVICE_TELEMETRY_SCHEMA } from "./service-telemetry.ts";
import { STORAGE_SCHEMA } from "./storage-tables.ts";

/**
 * Storage: embedded SQLite (node:sqlite, no native dependencies). The schema is in schema.ts and only the server
 * runs SQL, so the database can change (Postgres, or ClickHouse for events) without touching the SDKs or the dashboard.
 */
export type DB = DatabaseSync;

/** Path of the SQLite file: DATABASE_PATH, or pulso.db next to the server's package. */
export const databasePath = (env: Record<string, string | undefined>): string =>
  env.DATABASE_PATH ?? fileURLToPath(new URL("../pulso.db", import.meta.url));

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

/** The kinds of alert rules added after the first ones, each with the end of the CHECK list that it goes after. */
const ADDED_RULE_KINDS = [
  { kind: "'metric'", after: "'crash_free'" },
  { kind: "'release'", after: "'metric'" },
  { kind: "'service'", after: "'release'" },
];

/**
 * Widens the alert_rules kind check for the newer kinds of rules, rebuilding the table like `allowElfDebugFiles`.
 * alert_deliveries references alert_rules with ON DELETE CASCADE, so foreign keys must be off while the old
 * table is dropped or every delivery would go with it. The pragma does nothing inside a transaction, hence
 * the order. New columns are added afterwards through ADDED_COLUMNS.
 */
const allowNewRuleKinds = (db: DB) => {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alert_rules'").get() as
    { sql: string } | undefined;
  const missing = ADDED_RULE_KINDS.filter(({ kind }) => table && !table.sql.includes(kind));
  if (!table || missing.length === 0) return;
  const widened = missing.reduce((sql, { kind, after }) => sql.replace(`${after})`, `${after}, ${kind})`), table.sql);
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    tx(db, () => {
      db.exec(widened.replace("alert_rules", "alert_rules_wider"));
      db.exec("INSERT INTO alert_rules_wider SELECT * FROM alert_rules");
      db.exec("DROP TABLE alert_rules");
      db.exec("ALTER TABLE alert_rules_wider RENAME TO alert_rules");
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
export const BUSY_TIMEOUT = "PRAGMA busy_timeout = 5000";
/** A WAL that grew while something was reading gets smaller again. Without it SQLite keeps the largest size it had. */
export const WAL_SIZE = "PRAGMA journal_size_limit = 67108864";

export const openDb = (path: string): DB => {
  const db = new DatabaseSync(path);
  db.exec(BUSY_TIMEOUT);
  // Only a file that is new takes it. The sweeps give the space that they free back to the disk (giveBack).
  db.exec("PRAGMA auto_vacuum = INCREMENTAL");
  db.exec(WAL_SIZE);
  db.exec(SCHEMA);
  db.exec(OTA_SCHEMA);
  db.exec(OTA_POLICY_SCHEMA);
  db.exec(REGISTRY_SCHEMA);
  db.exec(RECOMMENDATION_SCHEMA);
  db.exec(ISSUE_FIX_SCHEMA);
  db.exec(ISSUE_FIX_REVIEW_SCHEMA);
  db.exec(MONITOR_SCHEMA);
  db.exec(SERVICE_INCIDENT_SCHEMA);
  db.exec(SERVICE_TELEMETRY_SCHEMA);
  db.exec(PROBE_SCHEMA);
  db.exec(BACKEND_CREDENTIAL_SCHEMA);
  db.exec(ERASURE_SCHEMA);
  db.exec(STORAGE_SCHEMA);
  db.exec(REPLACED_INDEXES);
  allowElfDebugFiles(db);
  allowNewRuleKinds(db);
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
    // SQLite already rolled some of them back, such as the ones that found the disk full.
    if (db.isTransaction) db.exec("ROLLBACK");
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

const pragma = (db: DB, name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0]);
/** The bytes of the pages with something, and of the ones that SQLite uses again before the file grows. */
export const pageBytes = (db: DB) => {
  const size = pragma(db, "page_size");
  const free = pragma(db, "freelist_count") * size;
  return { used: pragma(db, "page_count") * size - free, free };
};

/** Pages given back in one step, which takes some milliseconds. */
const GIVEN_BACK = 500;
/** Kept in the file, so that what a sweep frees each hour does not come and go. */
const KEPT_FREE = 16 * 1_048_576;
/** Gives the free pages back to the disk, a few at a time. In a file from before auto_vacuum they stay, to be used again. */
export const giveBack = function* (db: DB, keep = KEPT_FREE): Generator<void, void> {
  if (pragma(db, "auto_vacuum") !== 2) return;
  for (let free = pageBytes(db).free; free > keep;) {
    db.exec(`PRAGMA incremental_vacuum(${GIVEN_BACK})`);
    yield;
    const left = pageBytes(db).free;
    if (left >= free) return;
    free = left;
  }
};

/** What a step of a long deletion should take. */
const STEP_MS = 20;
/**
 * Runs a statement that deletes at most `?` rows, its last parameter, until it finds no more. Rows cost very different times,
 * so each step takes more or fewer than the one before to stay under some milliseconds.
 */
export const deleteInSteps = function* (
  db: DB,
  sql: string,
  args: readonly (string | number)[],
  elapsed: () => number = () => performance.now(),
): Generator<void, number> {
  const statement = db.prepare(sql);
  let [total, rows] = [0, 1_000];
  for (;;) {
    const started = elapsed();
    const deleted = Number(statement.run(...args, rows).changes);
    total += deleted;
    if (deleted < rows) return total;
    rows = Math.round(Math.min(5_000, Math.max(100, (rows * STEP_MS) / Math.max(elapsed() - started, 1))));
    yield;
  }
};

export const json = (value: unknown): string | null => (value === undefined || value === null ? null : JSON.stringify(value));

export const parse = <T = unknown>(text: unknown): T | null => {
  if (typeof text !== "string" || text === "") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};
