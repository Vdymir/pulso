// Disk helpers that backups share.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- synchronous disk access in a worker or in the command line.
import * as fs from "node:fs";

/** Flushes a file or directory to disk, so a power cut after the rename cannot leave an empty backup. */
export const sync = (path: string) => {
  const fd = fs.openSync(path, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

/** Fails before writing when the copy could fill the disk, which may be the one the live database uses. */
export const checkSpace = (dir: string, needed: number, what = "the backup needs") => {
  const { bavail, bsize } = fs.statfsSync(dir);
  const free = bavail * bsize;
  // Leave a tenth of the size as headroom so the server can keep writing.
  if (free < needed * 1.1) {
    const mb = (n: number) => `${Math.ceil(n / 1_048_576)} MB`;
    throw new Error(`Not enough free space in ${dir}: ${what} up to ${mb(needed * 1.1)} and ${mb(free)} are free`);
  }
};
