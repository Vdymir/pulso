// The files of Expo OTA updates in backups.
//
// They never change and their names are their SHA-256, so all the backups of a directory share one copy of each file
// in OTA_STORE, with the layout of the server's own directory. A backup stays a single database file, which decides
// the files it needs: the snapshot is taken first, and by then every file it names is on the server.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- copies and disk syncs run in a worker or in the command line, without an Effect runtime.
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers for the same code.
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { checkSpace, sync } from "./backup-disk.ts";
import { assetPath, hashOf } from "./ota-files.ts";
import { shortId } from "./util.ts";

/** Folder with the files, next to the backups. */
export const OTA_STORE = "pulso-ota-files";

interface Asset {
  appId: string;
  hash: string;
  size: number;
}

export interface OtaCopy {
  /** Files the backup needs. */
  files: number;
  /** The ones this run copied. */
  copied: number;
  /** The ones it could not find, or whose content does not match their hash. */
  missing: number;
}

/** Compressed copies of a file, and how to check them against its hash. */
const VARIANTS: [extension: string, decompress: (bytes: Uint8Array, options: { maxOutputLength: number }) => Uint8Array][] = [
  [".br", brotliDecompressSync],
  [".gz", gunzipSync],
];

/** The files that a database names. Databases from before OTA updates name none. */
const assetsOf = (dbPath: string): Asset[] => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ota_assets'").get()) return [];
    return db.prepare("SELECT app_id AS appId, hash, size FROM ota_assets").all() as unknown as Asset[];
  } finally {
    db.close();
  }
};

/** Null for a name that could leave the directory. Pulso never writes one, but a database can come from anywhere. */
const pathIn = (root: string, { appId, hash }: Asset): string | null =>
  /^[\w-]{1,100}$/.test(appId) && /^[\w-]{43}$/.test(hash) ? assetPath(root, appId, hash) : null;

const sizeOf = (path: string) => fs.statSync(path, { throwIfNoEntry: false })?.size;
/** The content of a file, or null when it is missing or does not match its hash. */
const readIntact = (path: string, { hash, size }: Asset): Uint8Array | null => {
  if (sizeOf(path) !== size) return null;
  const bytes = fs.readFileSync(path);
  return hashOf(bytes) === hash ? bytes : null;
};

/** Copies the files that `to` does not have, checking each one. A file only gets its name when it is complete. */
const copyAssets = (assets: Asset[], from: string, to: string, owner?: { uid: number; gid: number }): OtaCopy => {
  const result: OtaCopy = { files: assets.length, copied: 0, missing: 0 };
  const pending = assets.flatMap((asset) => {
    const [source, target] = [pathIn(from, asset), pathIn(to, asset)];
    return source && target && sizeOf(target) === asset.size ? [] : [{ asset, source, target }];
  });
  if (pending.length === 0) return result;
  const makeDir = (path: string) => {
    if (fs.existsSync(path)) return;
    makeDir(dirname(path));
    fs.mkdirSync(path, { mode: 0o700 });
    if (owner) fs.chownSync(path, owner.uid, owner.gid);
  };
  const write = (path: string, bytes: Uint8Array) => {
    const partial = `${path}.${shortId()}.partial`;
    try {
      fs.writeFileSync(partial, bytes, { flag: "wx", mode: 0o600 });
      if (owner) fs.chownSync(partial, owner.uid, owner.gid);
      sync(partial);
      fs.renameSync(partial, path);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  };
  makeDir(to);
  const needed = pending.reduce(
    (total, { source }) => total + ["", ".br", ".gz"].reduce((sum, ext) => sum + (source ? (sizeOf(source + ext) ?? 0) : 0), 0),
    0,
  );
  checkSpace(to, needed, "the files of OTA updates need");
  const changed = new Set<string>();
  for (const { asset, source, target } of pending) {
    const original = source && readIntact(source, asset);
    if (!original || !target) {
      result.missing++;
      continue;
    }
    makeDir(dirname(target));
    for (const [extension, decompress] of VARIANTS) {
      if (sizeOf(source + extension) === undefined) continue;
      const bytes = fs.readFileSync(source + extension);
      try {
        if (hashOf(decompress(bytes, { maxOutputLength: asset.size })) !== asset.hash) continue;
      } catch {
        // Only an optimization: the original is enough to serve the file.
        continue;
      }
      write(target + extension, bytes);
    }
    // Last, as the server does: when the original exists, all of it is in place.
    write(target, original);
    changed.add(dirname(target));
    result.copied++;
  }
  for (const dir of changed) sync(dir);
  return result;
};

/** Copies into the store of `dir` the files that the snapshot `dbPath` names. */
export const storeAssets = (dbPath: string, otaDir: string, dir: string): OtaCopy => {
  const store = resolve(dir, OTA_STORE);
  const real = (path: string) => (fs.existsSync(path) ? fs.realpathSync(path) : resolve(path));
  // Rotation deletes from the store, so it can never be the directory that serves the updates.
  if (real(store) === real(otaDir)) throw new Error(`PULSO_OTA_DIR cannot be ${store}, which belongs to the backups`);
  return copyAssets(assetsOf(dbPath), otaDir, store);
};

/** Brings back the files that the backup `source` names and the server does not have. */
export const restoreAssets = (source: string, otaDir: string, owner?: { uid: number; gid: number }): OtaCopy =>
  copyAssets(assetsOf(source), join(dirname(source), OTA_STORE), otaDir, owner);

/** Reads every file that the backup needs. Returns how many there are, and the paths missing or damaged. */
export const checkAssets = (path: string): { files: number; bad: string[] } => {
  const assets = assetsOf(path);
  const store = join(dirname(path), OTA_STORE);
  const bad = assets.flatMap((asset) => {
    const file = pathIn(store, asset);
    return file && readIntact(file, asset) ? [] : [file ?? `${asset.appId}/${asset.hash}`];
  });
  return { files: assets.length, bad };
};

/** Deletes from the store what none of the `backups` needs, such as the files of a deleted app. */
export const pruneAssets = (dir: string, backups: string[]): void => {
  const store = join(dir, OTA_STORE);
  if (!fs.existsSync(store)) return;
  let needed: Set<string | null>;
  try {
    needed = new Set(backups.flatMap((path) => assetsOf(path).map((asset) => pathIn(store, asset))));
  } catch {
    // A damaged backup cannot say what it needs, so nothing is safe to delete until rotation removes it.
    return;
  }
  for (const { name: app } of fs.readdirSync(store, { withFileTypes: true }).filter((entry) => entry.isDirectory()))
    for (const shard of fs.readdirSync(join(store, app), { withFileTypes: true })) {
      if (!shard.isDirectory() || !/^[0-9a-f]{2}$/.test(shard.name)) continue;
      const folder = join(store, app, shard.name);
      for (const name of fs.readdirSync(folder)) {
        const file = /^([0-9a-f]{64})(\.br|\.gz)?(\.[\w-]+\.partial)?$/.exec(name);
        // Partial files are left from an interrupted run: this one waits for the others.
        if (file && (file[3] || !needed.has(join(folder, file[1]!)))) fs.rmSync(join(folder, name), { force: true });
      }
      for (const path of [folder, join(store, app)]) if (fs.readdirSync(path).length === 0) fs.rmdirSync(path);
    }
};
