// The telemetry of the backends in a backup: a second file next to the one of the database, and only for who asks for it.
// It is most of the bytes, lives for days and says nothing of the apps, so without it a backup is whole.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- copies and renames run in a worker or in the command line, without an Effect runtime.
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers for the same code.
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checkSpace, sync } from "./backup-disk.ts";
import { hasOldTelemetry } from "./telemetry-move.ts";
import { shortId } from "./util.ts";

const SIDE = /^pulso-\d{8}T\d{6}Z-telemetry\.db$/;
/** The telemetry that goes with a backup of the database. */
export const sideOf = (backup: string) => join(dirname(backup), `${basename(backup).replace(/\.db$/, "")}-telemetry.db`);

/** What came of the telemetry in a backup. A problem there never costs the backup of the database. */
export interface TelemetryCopy {
  readonly path: string | null;
  readonly bytes: number;
  readonly problem: string | null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Throws unless `path` is an intact file of the telemetry. */
export const verifyTelemetry = (path: string): void => {
  let problem: string | undefined;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const [row] = db.prepare("PRAGMA integrity_check(1)").all() as { integrity_check: string }[];
      if (row?.integrity_check !== "ok") problem = row?.integrity_check ?? "integrity check returned nothing";
      else if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_state'").get())
        problem = "it is not a telemetry file of Pulso";
    } finally {
      db.close();
    }
  } catch (error) {
    problem = message(error);
  }
  if (problem) throw new Error(`${path} cannot be used as telemetry: ${problem}`);
};

/**
 * Copies the telemetry to `work`, a private directory, and gives it its name. Taken after the database: what is erased between
 * both is still known by the copy of the database, and never the other way around.
 */
export const copyTelemetry = (file: string, work: string, backup: string): TelemetryCopy => {
  const partial = join(work, "telemetry.db");
  try {
    if (!fs.existsSync(file)) throw new Error(`${file} does not exist`);
    const db = new DatabaseSync(file);
    try {
      const { size } = db.prepare("SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()").get() as {
        size: number;
      };
      checkSpace(dirname(backup), size, "the telemetry needs");
      db.prepare("VACUUM INTO ?").run(partial);
    } finally {
      db.close();
    }
    fs.chmodSync(partial, 0o600);
    verifyTelemetry(partial);
    sync(partial);
    const path = sideOf(backup);
    fs.renameSync(partial, path);
    return { path, bytes: fs.statSync(path).size, problem: null };
  } catch (error) {
    return { path: null, bytes: 0, problem: message(error) };
  }
};

/** Deletes the telemetry of backups that are no longer there. */
export const pruneTelemetryCopies = (dir: string) => {
  for (const name of fs.readdirSync(dir))
    if (SIDE.test(name) && !fs.existsSync(join(dir, name.replace("-telemetry.db", ".db"))))
      fs.rmSync(join(dir, name), { force: true });
};

/** What a restore did with the telemetry: `kept` is the one that was there, and `none` when there was none. */
export type RestoredTelemetry = {
  readonly state: "restored" | "kept" | "replaced_by_backup" | "none";
  readonly previous: string | null;
};

/**
 * Prepares the telemetry of a backup, and answers what puts it in its place once the database is ready. A backup without
 * telemetry leaves the current one, which is newer and only gets older. One from before it had its own file has it inside,
 * and brings it back on the next start, so the current one makes room.
 */
export const prepareTelemetry = (
  source: string,
  partialDb: string,
  file: string,
  { skip, suffix, owner }: { skip: boolean; suffix: string; owner: { uid: number; gid: number } | undefined },
) => {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : resolve(file);
  const side = sideOf(source);
  const current = fs.existsSync(target);
  const db = new DatabaseSync(partialDb, { readOnly: true });
  let inside: boolean;
  try {
    inside = hasOldTelemetry(db);
  } finally {
    db.close();
  }
  const partial = !skip && fs.existsSync(side) ? `${target}.${shortId()}.partial` : null;
  if (partial) {
    try {
      if (!fs.existsSync(dirname(target))) throw new Error(`The folder of ${target} does not exist`);
      checkSpace(dirname(target), fs.statSync(side).size, "the telemetry needs");
      fs.copyFileSync(side, partial, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(partial, 0o600);
      if (owner) fs.chownSync(partial, owner.uid, owner.gid);
      verifyTelemetry(partial);
      sync(partial);
    } catch (error) {
      fs.rmSync(partial, { force: true });
      throw new Error(
        `${message(error).replaceAll(partial, basename(side))}. Use --without-telemetry to restore only the database`,
        {
          cause: error,
        },
      );
    }
  }
  const replaces = partial !== null || inside;
  return {
    /** Files that make room, in the order to move them. */
    leaving: replaces && current ? ["", "-wal", "-shm"].map((end) => ({ from: target + end, to: target + suffix + end })) : [],
    /** The last step. */
    place: () => {
      if (!partial) return;
      fs.renameSync(partial, target);
      sync(dirname(target));
    },
    discard: () => {
      if (partial) for (const end of ["", "-wal", "-shm"]) fs.rmSync(partial + end, { force: true });
    },
    result: {
      state: partial ? "restored" : inside ? "replaced_by_backup" : current ? "kept" : "none",
      previous: replaces && current ? target + suffix : null,
    } satisfies RestoredTelemetry as RestoredTelemetry,
  };
};
