// The file of what backends send with OpenTelemetry: spans and logs. It is apart from the main database because it writes many
// times more, lives only for days, and nobody needs it to know what the apps did (docs/storage.md has the measurements).
//
// Credentials, permissions and the audit log stay in the main database, and no statement joins both files. Only one thread
// writes this one (telemetry-writer.ts). Everybody else opens it to read, and goes on without it when it cannot be read.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- looks at a file before SQLite would create it.
import { existsSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers.
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TelemetryProblem } from "./backend-signals.ts";
import { BACKEND_LOG_SCHEMA } from "./backend-log-tables.ts";
import { BACKEND_TRACE_SCHEMA } from "./backend-trace-tables.ts";
import { type DB, WAL_SIZE } from "./db.ts";

/** PULSO_TELEMETRY_PATH, or a file next to the main database: pulso.db has pulso-telemetry.db. */
export const telemetryPath = (env: Record<string, string | undefined>, dbPath: string): string => {
  const set = env.PULSO_TELEMETRY_PATH?.trim();
  if (!set) return join(dirname(dbPath), `${basename(dbPath).replace(/\.(?:db|sqlite3?)$/, "")}-telemetry.db`);
  if (resolve(set) === resolve(dbPath)) throw new Error("PULSO_TELEMETRY_PATH and DATABASE_PATH must be different files");
  return set;
};

export type { TelemetryProblem };
/** What to do about each one, for whoever runs the server. The dashboard has its own words. */
export const TELEMETRY_ADVICE: Record<TelemetryProblem, string> = {
  no_folder: "The folder of the telemetry file does not exist. Mount its disk, or change PULSO_TELEMETRY_PATH",
  corrupt:
    "The telemetry file is damaged. Stop Pulso, move the file away with its -wal and -shm files, and start again: the next one begins empty",
  locked: "Another program keeps the telemetry file locked. Close it. Pulso tries again by itself",
  disk_full: "The disk of the telemetry file is full. Free some space. Pulso goes on by itself",
  moving: "Pulso is moving the telemetry to its own file. Try again in some minutes",
  stopped: "What writes the telemetry is not running. Pulso starts it again by itself",
  failed: "The telemetry file cannot be opened. Check the path and its permissions. The log of the server has the reason",
};

const [BUSY, LOCKED, CORRUPT, FULL, NOT_A_DATABASE, IO] = [5, 6, 11, 13, 26, 10];
/** What an error of SQLite means, or null when it is not one of the file. */
export const problemOf = (error: unknown): TelemetryProblem | null => {
  if (error instanceof MissingFolder) return "no_folder";
  // Only what writes it creates it.
  if (error instanceof MissingFile) return "stopped";
  const code = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof code !== "number") return null;
  // The extended codes keep the main one in their first byte.
  const kind = code % 256;
  if (kind === BUSY || kind === LOCKED) return "locked";
  if (kind === CORRUPT || kind === NOT_A_DATABASE) return "corrupt";
  if (kind === FULL) return "disk_full";
  if (kind === IO || kind === 14 || kind === 8) return "failed";
  return null;
};
/** The disk has no room, or does not take what is written. Trying again later may work. */
export const isDiskError = (error: unknown) => {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && (code % 256 === FULL || code % 256 === IO);
};

class MissingFolder extends Error {}
class MissingFile extends Error {}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
-- Overwrite deleted rows, as in the main database.
PRAGMA secure_delete = ON;

-- What this file knows of itself, such as how far the move from the main database got (telemetry-move.ts).
CREATE TABLE IF NOT EXISTS telemetry_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
${BACKEND_TRACE_SCHEMA}
${BACKEND_LOG_SCHEMA}
`;

/** Opens the file to write, and creates it when it is not there. A folder is never created: it may be a disk that is missing. */
export const openTelemetry = (path: string): DB => {
  if (path !== ":memory:" && !existsSync(dirname(resolve(path)))) throw new MissingFolder(TELEMETRY_ADVICE.no_folder);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    // Before the first table, or it would need a VACUUM.
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    db.exec(WAL_SIZE);
    db.exec(SCHEMA);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};

/** Opens it only to read. It does not wait long for a lock, because the caller may be the thread that answers the apps. */
export const openTelemetryReader = (path: string): DB => {
  if (!existsSync(dirname(resolve(path)))) throw new MissingFolder(TELEMETRY_ADVICE.no_folder);
  // SQLite would create an empty one.
  if (!existsSync(path)) throw new MissingFile(`${basename(path)} is not there yet`);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 250");
    db.prepare("SELECT 1 FROM telemetry_state LIMIT 1").get();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};
