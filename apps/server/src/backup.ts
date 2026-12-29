// Backups of the SQLite database: create, verify, rotate and restore.
//
// `VACUUM INTO` copies a consistent snapshot through its own connection, so it works while the server
// writes. Copying the file by hand does not: recent data lives in the WAL until a checkpoint.
//
// A backup only gets its final name after it passes an integrity check, so every `pulso-*.db` in the directory
// can be restored. The names carry the time, which makes the directory the only state: it survives restarts and
// restores without a row in the database. The files of OTA updates are outside the database: see backup-ota.ts.
// So is the telemetry of the backends, which is not part of a backup unless somebody asks for it: see backup-telemetry.ts.
import { DateTime } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- copies, renames and disk syncs run in a worker or in the command line, without an Effect runtime.
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers for the same code.
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checkSpace, sync } from "./backup-disk.ts";
import { type OtaCopy, pruneAssets, restoreAssets, storeAssets } from "./backup-ota.ts";
import {
  copyTelemetry,
  prepareTelemetry,
  pruneTelemetryCopies,
  type RestoredTelemetry,
  sideOf,
  type TelemetryCopy,
} from "./backup-telemetry.ts";
import { defaultOtaDir } from "./ota-files.ts";
import { telemetryPath } from "./telemetry-file.ts";
import { DAY, nowMillis, shortId } from "./util.ts";

const HOUR = 3_600_000;
const NAME = /^pulso-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.db$/;
/** Private directory where a backup is written and checked before it gets its name. */
const PARTIAL = /^\.pulso-partial-[\w-]{12}$/;
/** Tables every Pulso database has had since its first version. */
const REQUIRED_TABLES = ["apps", "events"];
const SQLITE_BUSY = 5;

export interface BackupConfig {
  dir: string;
  intervalMs: number;
  /** How many backups to keep. Older ones are deleted after a new one succeeds. */
  keep: number;
  /** Also copy the telemetry of the backends. */
  telemetry?: true;
}

export interface BackupFile {
  name: string;
  path: string;
  /** When it was taken, from its name. */
  at: number;
  bytes: number;
  /** Of the telemetry next to it, or null when it has none. */
  telemetryBytes: number | null;
}

export interface CreatedBackup extends BackupFile {
  ota: OtaCopy;
  /** Null when nobody asked for it. */
  telemetry: TelemetryCopy | null;
}

/** PULSO_BACKUP_TELEMETRY: off without it. */
export const withTelemetry = (env: Record<string, string | undefined>): boolean => {
  const value = env.PULSO_BACKUP_TELEMETRY?.trim().toLowerCase() || "off";
  if (value !== "on" && value !== "off") throw new Error("PULSO_BACKUP_TELEMETRY must be on or off");
  return value === "on";
};

/** Backup settings from the environment, or null when PULSO_BACKUP_DIR is unset. */
export const parseBackupConfig = (env: Record<string, string | undefined>): BackupConfig | null => {
  const dir = env.PULSO_BACKUP_DIR?.trim();
  if (!dir) return null;
  const number = (name: string, fallback: number, min: number, max: number) => {
    const text = env[name]?.trim();
    if (!text) return fallback;
    const value = Number(text);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}`);
    }
    return value;
  };
  return {
    dir: resolve(dir),
    intervalMs: number("PULSO_BACKUP_INTERVAL_HOURS", 24, 1, 720) * HOUR,
    keep: number("PULSO_BACKUP_KEEP", 7, 1, 1000),
    ...(withTelemetry(env) ? { telemetry: true } : {}),
  };
};

const stamp = (at: number) => `${DateTime.formatIso(DateTime.makeUnsafe(at)).slice(0, 19).replace(/[-:]/g, "")}Z`;

/** Finished backups in `dir`, newest first. Other files are ignored. */
export const listBackups = (dir: string): BackupFile[] => {
  if (!fs.existsSync(dir)) return [];
  const files: BackupFile[] = [];
  for (const name of fs.readdirSync(dir)) {
    const m = NAME.exec(name);
    if (!m) continue;
    const at = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
    const stat = fs.statSync(join(dir, name), { throwIfNoEntry: false });
    if (Number.isNaN(at) || !stat?.isFile()) continue;
    const side = fs.statSync(sideOf(join(dir, name)), { throwIfNoEntry: false });
    files.push({ name, path: join(dir, name), at, bytes: stat.size, telemetryBytes: side?.isFile() ? side.size : null });
  }
  return files.sort((a, b) => b.at - a.at);
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Throws unless `path` is an intact Pulso database. */
export const verifyBackup = (path: string): void => {
  if (!fs.existsSync(path)) throw new Error(`${path} does not exist`);
  let problem: string | undefined;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare("PRAGMA integrity_check(1)").all() as { integrity_check: string }[];
      if (rows[0]?.integrity_check !== "ok") problem = rows[0]?.integrity_check ?? "integrity check returned nothing";
      const tables = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name),
      );
      if (!problem && !REQUIRED_TABLES.every((t) => tables.has(t))) problem = "it is not a Pulso database";
    } finally {
      db.close();
    }
  } catch (error) {
    problem = message(error);
  }
  if (problem) throw new Error(`${path} cannot be used as a backup: ${problem}`);
};

/** Takes one verified backup of the database at `dbPath`, and of the file of the telemetry when there is one here. Blocks while it runs: the server calls it in a worker. */
export const createBackup = (
  dbPath: string,
  dir: string,
  at = nowMillis(),
  otaDir = defaultOtaDir(dbPath),
  telemetryFile: string | null = null,
): CreatedBackup => {
  if (!fs.existsSync(dbPath)) throw new Error(`${dbPath} does not exist`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Two backups in the same second must not replace each other.
  let time = Math.floor(at / 1000) * 1000;
  while (fs.existsSync(join(dir, `pulso-${stamp(time)}.db`))) time += 1000;
  const name = `pulso-${stamp(time)}.db`;
  const path = join(dir, name);
  const work = join(dir, `.pulso-partial-${shortId()}`);
  const partial = join(work, name);
  let ota: OtaCopy;
  let telemetry: TelemetryCopy | null = null;
  try {
    // Not `readOnly`: after a clean stop there is no WAL index, and only a writable connection can create it.
    const db = new DatabaseSync(dbPath);
    try {
      const { size } = db.prepare("SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()").get() as {
        size: number;
      };
      checkSpace(dir, size);
      // SQLite creates the file with the default mode, so a private directory protects it from the first byte.
      fs.mkdirSync(work, { mode: 0o700 });
      db.prepare("VACUUM INTO ?").run(partial);
    } finally {
      db.close();
    }
    fs.chmodSync(partial, 0o600);
    verifyBackup(partial);
    // Before the database gets its name, so a backup that can be restored always has its files.
    ota = storeAssets(partial, otaDir, dir);
    sync(partial);
    if (telemetryFile !== null) telemetry = copyTelemetry(telemetryFile, work, path);
    fs.renameSync(partial, path);
    sync(dir);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return {
    name,
    path,
    at: time,
    bytes: fs.statSync(path).size,
    telemetryBytes: telemetry?.path ? telemetry.bytes : null,
    ota,
    telemetry,
  };
};

/** Deletes all but the newest `keep` backups, and what interrupted runs left behind. Never touches other files. */
export const pruneBackups = (dir: string, keep: number, now = nowMillis()): string[] => {
  const old = listBackups(dir).slice(Math.max(1, keep));
  for (const file of old) for (const path of [file.path, sideOf(file.path)]) fs.rmSync(path, { force: true });
  let running = false;
  for (const name of fs.readdirSync(dir)) {
    if (!PARTIAL.test(name)) continue;
    const path = join(dir, name);
    // A large backup may still be running from the command line.
    const stat = fs.statSync(path, { throwIfNoEntry: false });
    if (stat && now - stat.mtimeMs > DAY) fs.rmSync(path, { recursive: true, force: true });
    else running = true;
  }
  // A backup without a name yet may count on files that no other one needs. The next rotation deletes the rest.
  if (!running) {
    pruneTelemetryCopies(dir);
    pruneAssets(
      dir,
      listBackups(dir).map((file) => file.path),
    );
  }
  return old.map((file) => file.name);
};

/**
 * Throws when another process has the database open. Leaving WAL mode needs an exclusive lock, which SQLite denies
 * while any other connection exists, even an idle one. It also moves the WAL into the main file.
 */
const claim = (dbPath: string, force: boolean) => {
  try {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA busy_timeout = 1000");
      db.prepare("PRAGMA journal_mode = DELETE").get();
    } finally {
      db.close();
    }
  } catch (error) {
    if (((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY) {
      throw new Error("The database is in use. Stop Pulso before you restore a backup", { cause: error });
    }
    if (!force) {
      throw new Error(`The current database cannot be read (${message(error)}). Stop Pulso and use --force to replace it`, {
        cause: error,
      });
    }
  }
};

export interface RestoreResult {
  /** Where the replaced database went, or null when there was none. */
  previous: string | null;
  /** Files of OTA updates that came back. The ones in `missing` are neither in the backup nor on the server. */
  ota: OtaCopy;
  telemetry: RestoredTelemetry;
}

/**
 * Replaces the database at `dbPath` with a verified copy of `source`. The server must be stopped. The current
 * database is renamed, not deleted, and stays in place when anything fails. Files of OTA updates are only added.
 */
export const restoreBackup = (
  source: string,
  dbPath: string,
  {
    force = false,
    at = nowMillis(),
    otaDir = defaultOtaDir(dbPath),
    telemetryFile = telemetryPath({}, dbPath),
    withoutTelemetry = false,
  }: { force?: boolean; at?: number; otaDir?: string; telemetryFile?: string; withoutTelemetry?: boolean } = {},
): RestoreResult => {
  if (!fs.existsSync(source)) throw new Error(`${source} does not exist`);
  // Follow a symbolic link, so the database it points to is the one replaced.
  const target = fs.existsSync(dbPath) ? fs.realpathSync(dbPath) : resolve(dbPath);
  if (fs.realpathSync(source) === target) throw new Error("The backup and the current database are the same file");
  const dir = dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const current = fs.statSync(target, { throwIfNoEntry: false });
  const partial = `${target}.${shortId()}.partial`;
  const suffix = `.before-restore-${stamp(at)}`;
  const owner = current && process.getuid?.() === 0 ? { uid: current.uid, gid: current.gid } : undefined;
  let ota: OtaCopy;
  let telemetry: ReturnType<typeof prepareTelemetry> | undefined;
  const moved: [from: string, to: string][] = [];
  try {
    checkSpace(dir, fs.statSync(source).size);
    fs.copyFileSync(source, partial, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(partial, current ? current.mode & 0o777 : 0o600);
    // Run as root, the copy would belong to root and the server could not open it.
    if (owner) fs.chownSync(partial, owner.uid, owner.gid);
    // Check the copy, not the source: it is the file the server will use.
    verifyBackup(partial);
    sync(partial);
    telemetry = prepareTelemetry(source, partial, telemetryFile, { skip: withoutTelemetry, suffix, owner });
    if (current) claim(target, force);
    ota = restoreAssets(source, otaDir, owner);
    // A leftover WAL belongs to the old database: next to the restored one, SQLite could apply it.
    const leaving = ["", "-wal", "-shm"].map((side) => ({ from: target + side, to: target + suffix + side }));
    for (const { from, to } of [...leaving, ...telemetry.leaving]) {
      if (!fs.existsSync(from)) continue;
      if (fs.existsSync(to)) throw new Error(`${to} already exists`);
      fs.renameSync(from, to);
      moved.push([from, to]);
    }
    // First the telemetry: a stop between both leaves no database, which nobody can take for a finished restore.
    telemetry.place();
    fs.renameSync(partial, target);
    sync(dir);
  } catch (error) {
    for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
    fs.rmSync(partial, { force: true });
    telemetry?.discard();
    // SQLite may have created these to read the copy.
    for (const side of ["-wal", "-shm"]) fs.rmSync(partial + side, { force: true });
    throw new Error(message(error).replaceAll(partial, basename(source)), { cause: error });
  }
  return { previous: current ? target + suffix : null, ota, telemetry: telemetry.result };
};

/** "incomplete": the last backup lacks the telemetry, or files of OTA updates that the server itself has lost. */
export type BackupState = "off" | "pending" | "ok" | "stale" | "failed" | "incomplete";

export interface BackupStatus {
  state: BackupState;
  /** Newest backup in the directory, taken by the server or the command line. */
  last: { at: number; bytes: number } | null;
  /** Why the last attempt since the server started failed or is incomplete. */
  error: { at: number; message: string } | null;
}

/** Says which files a backup lacks and what brings them back. */
export const lostFiles = (count: number) =>
  `${count} OTA update ${count === 1 ? "file is" : "files are"} missing or damaged on the server. Delete the damaged ones, which "backup verify" lists, and publish those updates again from their exports`;

/** Says why the telemetry is not in a backup that should have it. */
export const lostTelemetry = (problem: string) => `The telemetry of the backends was not copied: ${problem}`;

export type WorkerResult = { ok: true; file: CreatedBackup; removed: string[] } | { ok: false; message: string };
export interface WorkerJob {
  dbPath: string;
  otaDir: string;
  dir: string;
  keep: number;
  at: number;
  /** The file of the telemetry, or null when it is not part of the backups. */
  telemetry: string | null;
}

/** Runs one backup in a worker thread: copying a large database would otherwise block every request. */
const runInWorker = (job: WorkerJob): Promise<WorkerResult> =>
  new Promise((done) => {
    const worker = new Worker(new URL("./backup-worker.ts", import.meta.url));
    const finish = (result: WorkerResult) => {
      worker.terminate();
      done(result);
    };
    worker.onmessage = (event: MessageEvent<WorkerResult>) => finish(event.data);
    worker.onerror = (event) => finish({ ok: false, message: event.message || "The backup worker stopped" });
    worker.postMessage(job);
  });

/** Scheduled backups of the running server. */
export const createBackups = (
  dbPath: string,
  config: BackupConfig | null,
  {
    now = nowMillis,
    run = runInWorker,
    otaDir = defaultOtaDir(dbPath),
    telemetryFile = telemetryPath({}, dbPath),
  }: {
    now?: () => number;
    otaDir?: string;
    telemetryFile?: string;
    run?: ((job: WorkerJob) => Promise<WorkerResult>) | undefined;
  } = {},
) => {
  let error: BackupStatus["error"] = null;
  /** The last backup worked, but the server had lost files that it needs. */
  let incomplete: BackupStatus["error"] = null;
  let running: Promise<WorkerResult> | null = null;

  /** Newest backup that is not from the future, which a clock change could leave behind. */
  const newest = (): BackupFile | undefined =>
    config ? listBackups(config.dir).find((file) => file.at <= now() + 60_000) : undefined;

  const due = (): boolean => {
    if (!config || running) return false;
    // After a failure wait an hour, instead of retrying at every tick.
    if (error) return now() - error.at >= HOUR;
    const last = newest();
    return !last || now() - last.at >= config.intervalMs;
  };

  return {
    due,

    /** Takes a backup when one is due. Resolves to null when there is nothing to do. */
    tick: async (): Promise<WorkerResult | null> => {
      if (!config) return null;
      let result: WorkerResult;
      try {
        if (!due()) return null;
        running = run({
          dbPath,
          otaDir,
          dir: config.dir,
          keep: config.keep,
          at: now(),
          telemetry: config.telemetry ? telemetryFile : null,
        });
        result = await running;
      } catch (cause) {
        result = { ok: false, message: message(cause) };
      } finally {
        running = null;
      }
      error = result.ok ? null : { at: now(), message: result.message };
      if (result.ok) {
        const { missing } = result.file.ota;
        const { problem } = result.file.telemetry ?? { problem: null };
        const left = [...(missing > 0 ? [lostFiles(missing)] : []), ...(problem ? [lostTelemetry(problem)] : [])];
        incomplete = left.length > 0 ? { at: now(), message: left.join(". ") } : null;
      }
      return result;
    },

    status: (): BackupStatus => {
      if (!config) return { state: "off", last: null, error: null };
      let file: BackupFile | undefined;
      try {
        file = newest();
      } catch (cause) {
        return { state: "failed", last: null, error: error ?? { at: now(), message: message(cause) } };
      }
      const last = file ? { at: file.at, bytes: file.bytes } : null;
      if (error) return { state: "failed", last, error };
      if (!last) return { state: "pending", last, error };
      if (now() - last.at > 2 * config.intervalMs) return { state: "stale", last, error };
      return { state: incomplete ? "incomplete" : "ok", last, error: incomplete };
    },
  };
};

export type Backups = ReturnType<typeof createBackups>;
