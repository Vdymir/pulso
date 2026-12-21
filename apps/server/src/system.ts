// System status: what this server runs, how much it stores and how much room is left.
//
// The database is synchronous and the server single threaded, so everything here reads file metadata,
// SQLite's own counters or a bounded index range. No paths, environment values or secrets.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- file and volume sizes need synchronous node:fs.
import { statfsSync, statSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the volume of the database is its directory's.
import { dirname } from "node:path";
import pkg from "../package.json" with { type: "json" };
import type { DB } from "./db.ts";
import type { Check } from "./security.ts";
import { DAY } from "./util.ts";

export interface DatabaseStatus {
  sizeBytes: number | null;
  walBytes: number | null;
  /** Pages SQLite reuses before the file grows again. */
  freeBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
}

const MIB = 1024 ** 2;
/**
 * A checkpoint copies the WAL into the main file, so the volume needs at least that much room. This floor
 * covers a WAL that is still small when the check runs: one large debug file upload can grow it past it.
 */
const MIN_HEADROOM = 64 * MIB;
/** Debug file uploads of up to 500 MB go through the WAL, so only warn well above that. */
export const WAL_LIMIT = 1024 * MIB;

/** A check is left out when its facts cannot be read, rather than reported as passed. */
export const systemChecks = ({ walBytes, diskFreeBytes, diskTotalBytes }: DatabaseStatus): Check[] => {
  const checks: Check[] = [];
  if (diskFreeBytes !== null && diskTotalBytes) {
    const ratio = diskFreeBytes / diskTotalBytes;
    const headroom = Math.max(walBytes ?? 0, MIN_HEADROOM);
    checks.push({
      id: "disk_space",
      level: ratio < 0.05 || diskFreeBytes < headroom ? "risk" : ratio < 0.2 ? "warn" : "ok",
      data: { freeBytes: diskFreeBytes, totalBytes: diskTotalBytes },
    });
  }
  if (walBytes !== null) {
    checks.push({ id: "wal_size", level: walBytes > WAL_LIMIT ? "warn" : "ok", data: { walBytes } });
  }
  return checks;
};

const attempt = <T>(read: () => T): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

const databaseStatus = (db: DB): DatabaseStatus => {
  const pragma = (name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0]);
  // Empty for an in-memory database.
  const file = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find(
    (d) => d.name === "main",
  )?.file;
  const volume = file ? attempt(() => statfsSync(dirname(file))) : null;
  return {
    sizeBytes: file ? attempt(() => statSync(file).size) : null,
    // SQLite removes the WAL when the last connection closes: no file means nothing is waiting in it.
    walBytes: file ? attempt(() => statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) : null,
    freeBytes: attempt(() => pragma("freelist_count") * pragma("page_size")),
    diskFreeBytes: volume ? volume.bavail * volume.bsize : null,
    diskTotalBytes: volume ? volume.blocks * volume.bsize : null,
  };
};

export const createSystem = (db: DB, now: () => number) => {
  const startedAt = now();
  return () => {
    const checkedAt = now();
    // Only reads the last 7 days of each app from the events_received index.
    const received = db.prepare(
      "SELECT COUNT(*) week, COALESCE(SUM(received_at >= ?), 0) day FROM events WHERE app_id = ? AND received_at >= ?",
    );
    const apps = (db.prepare("SELECT id, name FROM apps ORDER BY created_at").all() as { id: string; name: string }[]).map(
      ({ id, name }) => {
        const { day, week } = received.get(checkedAt - DAY, id, checkedAt - 7 * DAY) as { day: number; week: number };
        return { id, name, events24h: Number(day), events7d: Number(week) };
      },
    );
    const database = databaseStatus(db);
    return {
      checkedAt,
      version: pkg.version,
      bunVersion: Bun.version,
      startedAt,
      database,
      apps,
      checks: systemChecks(database),
    };
  };
};
