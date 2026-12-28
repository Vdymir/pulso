import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests move, damage and compare real files.
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBackup, createBackups, listBackups, pruneBackups, restoreBackup, verifyBackup } from "../src/backup.ts";
import { checkAssets, OTA_STORE } from "../src/backup-ota.ts";
import { type DB, openDb } from "../src/db.ts";
import { makeSigner, otaServer, type OtaServer, readPart, sha256, type Signer, verifies } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 27, 16, 0, 0);
const CLI = fileURLToPath(new URL("../src/backup-cli.ts", import.meta.url));
/** Text compresses, so the server keeps the variants of these too. */
const bundle = (name: string) => `${name} `.repeat(2_000);

let signer: Signer;
let root: string;
let dbPath: string;
let otaDir: string;
let dir: string;
let store: string;
let db: DB;
let server: OtaServer;
let appId: string;

beforeAll(async () => {
  signer = await makeSigner();
});
beforeEach(async () => {
  root = await tempDir("backup-ota");
  [dbPath, otaDir, dir] = [join(root, "pulso.db"), join(root, "ota"), join(root, "backups")];
  store = join(dir, OTA_STORE);
  db = openDb(dbPath);
  server = await otaServer({ db, otaDir });
  appId = await server.createOtaApp(signer);
});
afterEach(() => {
  if (db.isOpen) db.close();
});

/** Every file under a directory, by its relative path. */
const filesIn = (path: string): string[] =>
  fs.existsSync(path)
    ? (fs.readdirSync(path, { recursive: true }) as string[]).filter((name) => fs.statSync(join(path, name)).isFile()).sort()
    : [];
const fileOf = (base: string, content: string, app = appId) => {
  const hex = Buffer.from(sha256(content), "base64url").toString("hex");
  return join(base, app, hex.slice(0, 2), hex);
};
/** Downloads the current update like an installed app: checks the signature and the hash of every file. */
const install = async (from: OtaServer, app = appId) => {
  const response = await from.ask(app);
  expect(response.status).toBe(200);
  const { headers, body } = readPart(response, await response.text());
  expect(verifies(body, headers.get("expo-signature"), signer.pem)).toBe(true);
  const manifest = JSON.parse(body);
  for (const asset of [manifest.launchAsset, ...manifest.assets]) {
    const file = await from.app.request(new URL(asset.url).pathname);
    expect(file.status).toBe(200);
    expect(sha256(new Uint8Array(await file.arrayBuffer()))).toBe(asset.hash);
  }
  return manifest.id as string;
};

describe("create", () => {
  it("keeps one copy of each file for all the backups", async () => {
    await server.release(appId, signer, bundle("one"));
    const first = createBackup(dbPath, dir, T0);
    expect(first.ota).toEqual({ files: 2, copied: 2, missing: 0 });
    expect(filesIn(store)).toEqual(filesIn(otaDir));
    expect(filesIn(store).filter((name) => name.endsWith(".br"))).toHaveLength(2);
    const one = fileOf(store, bundle("one"));
    expect(fs.statSync(one).mode & 0o777).toBe(0o600);
    expect(fs.statSync(store).mode & 0o777).toBe(0o700);
    const { ino } = fs.statSync(one);

    await server.release(appId, signer, bundle("two"));
    expect(createBackup(dbPath, dir, T0 + HOUR).ota).toEqual({ files: 4, copied: 2, missing: 0 });
    expect(fs.statSync(one).ino).toBe(ino);
    expect(fs.readdirSync(dir).sort()).toEqual(["pulso-20261227T160000Z.db", "pulso-20261227T170000Z.db", OTA_STORE].sort());
  });

  it("is complete while updates are being published", async () => {
    let clock = T0;
    const backups = createBackups(dbPath, { dir, intervalMs: HOUR, keep: 100 }, { now: () => (clock += HOUR) });
    let publishing = true;
    const publish = async () => {
      for (let i = 0; i < 25; i++) await server.release(appId, signer, bundle(`update ${i}`));
      publishing = false;
    };
    const copy = async () => {
      while (publishing) expect(await backups.tick()).toMatchObject({ ok: true, file: { ota: { missing: 0 } } });
    };
    await Promise.all([publish(), copy()]);
    const files = listBackups(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const { path } of files) expect(checkAssets(path).bad).toEqual([]);
  }, 30_000);

  it("still saves the database when the server lost files, and says that the backup is incomplete", async () => {
    await server.release(appId, signer, "one");
    fs.rmSync(fileOf(otaDir, "one"));
    fs.writeFileSync(fileOf(otaDir, "png one"), "PNG ONE");
    const backups = createBackups(dbPath, { dir, intervalMs: HOUR, keep: 7 }, { now: () => T0 });
    expect(await backups.tick()).toMatchObject({ ok: true, file: { ota: { files: 2, copied: 0, missing: 2 } } });
    const status = backups.status();
    expect(status).toMatchObject({ state: "incomplete", last: { at: T0 }, error: { at: T0 } });
    expect(status.error?.message).toContain("2 OTA update files are missing or damaged");
    expect(filesIn(store)).toEqual([]);
    verifyBackup(listBackups(dir)[0]!.path);
  });

  it("refuses to share its folder with the server, because rotation deletes from it", async () => {
    await server.release(appId, signer, "one");
    fs.mkdirSync(dir);
    fs.symlinkSync(otaDir, store);
    expect(() => createBackup(dbPath, dir, T0, otaDir)).toThrow("PULSO_OTA_DIR cannot be");
    expect(fs.readdirSync(dir)).toEqual([OTA_STORE]);
  });
});

describe("prune", () => {
  it("deletes the files of a deleted app with the last backup that needs them", async () => {
    const other = await server.createOtaApp(signer, "Other");
    await server.release(appId, signer, "one");
    await server.release(other, signer, "one");
    createBackup(dbPath, dir, T0);
    expect((await server.call(`/api/apps/${other}`, { method: "DELETE" })).status).toBeLessThan(300);
    createBackup(dbPath, dir, T0 + HOUR);
    pruneBackups(dir, 2, T0 + HOUR);
    expect(fs.existsSync(fileOf(store, "one", other))).toBe(true);

    const notes = join(store, appId, "notes.txt");
    fs.writeFileSync(notes, "mine");
    // Another run may count on files that no finished backup needs yet.
    const running = join(dir, ".pulso-partial-aaaaaaaaaaaa");
    fs.mkdirSync(running);
    fs.utimesSync(running, T0 / 1000, T0 / 1000);
    pruneBackups(dir, 1, T0 + HOUR);
    expect(listBackups(dir)).toHaveLength(1);
    expect(fs.existsSync(fileOf(store, "one", other))).toBe(true);

    fs.rmdirSync(running);
    pruneBackups(dir, 1, T0 + HOUR);
    expect(fs.existsSync(join(store, other))).toBe(false);
    expect(fs.existsSync(notes)).toBe(true);
    expect(checkAssets(listBackups(dir)[0]!.path)).toEqual({ files: 2, bad: [] });
  });

  it("deletes nothing while a damaged backup cannot say what it needs", async () => {
    await server.release(appId, signer, "one");
    const { path } = createBackup(dbPath, dir, T0);
    fs.writeFileSync(path, "not a database ".repeat(1000));
    pruneBackups(dir, 1, T0);
    expect(fs.existsSync(fileOf(store, "one"))).toBe(true);
  });
});

describe("restore", () => {
  it("delivers the updates of the backup from a new server", async () => {
    const id = await server.release(appId, signer, bundle("one"));
    const { name } = createBackup(dbPath, dir, T0);
    // Only the backup directory survives, on another machine.
    const moved = join(root, "elsewhere", "copies");
    fs.cpSync(dir, moved, { recursive: true });
    const fresh = join(root, "new", "pulso.db");
    expect(restoreBackup(join(moved, name), fresh).ota).toEqual({ files: 2, copied: 2, missing: 0 });
    expect(filesIn(join(root, "new", "ota"))).toEqual(filesIn(otaDir));
    const restored = openDb(fresh);
    try {
      const other = await otaServer({ db: restored, otaDir: join(root, "new", "ota") });
      expect(await install(other)).toBe(id);
      expect(await other.release(appId, signer, "after the restore")).toBeString();
    } finally {
      restored.close();
    }
  });

  it("goes back in time without deleting newer files, which the replaced database needs", async () => {
    const first = await server.release(appId, signer, "one");
    const { path } = createBackup(dbPath, dir, T0);
    await server.release(appId, signer, "two");
    fs.rmSync(fileOf(otaDir, "one"));
    db.close();
    const { previous, ota } = restoreBackup(path, dbPath, { at: T0 });
    expect(ota).toEqual({ files: 2, copied: 1, missing: 0 });
    expect(fs.existsSync(fileOf(otaDir, "two"))).toBe(true);
    db = openDb(dbPath);
    expect(await install(await otaServer({ db, otaDir }))).toBe(first);
    expect(fs.existsSync(previous!)).toBe(true);
  });

  it("restores backups without files, from before they were included", async () => {
    await server.release(appId, signer, "one");
    const { path } = createBackup(dbPath, dir, T0);
    fs.rmSync(store, { recursive: true });
    const fresh = join(root, "new", "pulso.db");
    expect(restoreBackup(path, fresh).ota).toEqual({ files: 2, copied: 0, missing: 2 });

    // A database from before OTA updates has no such table, and nothing is created for it.
    db.exec("DROP TABLE ota_updates; DROP TABLE ota_assets");
    const old = createBackup(dbPath, dir, T0 + HOUR);
    expect(old.ota).toEqual({ files: 0, copied: 0, missing: 0 });
    expect(fs.existsSync(store)).toBe(false);
    const older = join(root, "older", "pulso.db");
    expect(restoreBackup(old.path, older).ota.files).toBe(0);
    expect(fs.readdirSync(dirname(older))).toEqual(["pulso.db"]);
  });

  it("changes nothing when the files cannot be written, and never copies a damaged one", async () => {
    await server.release(appId, signer, "one");
    const { path } = createBackup(dbPath, dir, T0);
    await server.release(appId, signer, "two");
    db.close();
    const blocked = join(root, "blocked");
    fs.writeFileSync(blocked, "a file where the directory should be");
    expect(() => restoreBackup(path, dbPath, { otaDir: blocked })).toThrow();
    expect(fs.readdirSync(root).filter((name) => /partial|before-restore/.test(name))).toEqual([]);
    db = openDb(dbPath);
    expect(db.prepare("SELECT COUNT(*) AS n FROM ota_updates").get()).toEqual({ n: 2 });

    fs.writeFileSync(fileOf(store, "one"), "0ne");
    const fresh = join(root, "new", "pulso.db");
    expect(restoreBackup(path, fresh).ota).toEqual({ files: 2, copied: 1, missing: 1 });
    expect(fs.existsSync(fileOf(join(root, "new", "ota"), "one"))).toBe(false);
  });

  it("never leaves the folder because of what a database says", async () => {
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("INSERT INTO ota_assets (app_id, hash, size, created_at) VALUES (?, ?, 3, 0)").run("../../escape", sha256("one"));
    expect(createBackup(dbPath, dir, T0).ota).toEqual({ files: 1, copied: 0, missing: 1 });
    expect(fs.existsSync(join(root, "escape"))).toBe(false);
  });
});

describe("command line", () => {
  it("creates, verifies and restores with the server's PULSO_OTA_DIR", async () => {
    const custom = join(root, "custom-ota");
    const cli = (target: string, ...args: string[]) => {
      const env = { ...process.env, DATABASE_PATH: target, PULSO_BACKUP_DIR: dir, PULSO_OTA_DIR: custom };
      const run = Bun.spawnSync(["bun", CLI, ...args], { env });
      return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
    };
    await server.release(appId, signer, "one");
    fs.renameSync(otaDir, custom);
    expect(cli(dbPath, "create").out).toContain(`2 OTA update files in ${store}, 2 of them new`);
    const { name } = listBackups(dir)[0]!;
    expect(cli(dbPath, "verify", name).out).toContain("is intact, with its 2 OTA update files");

    fs.rmSync(custom, { recursive: true });
    const fresh = join(root, "new", "pulso.db");
    expect(cli(fresh, "restore", name).out).toContain(`Copied 2 OTA update files to ${custom}`);
    expect(filesIn(custom)).toEqual(filesIn(store));

    fs.writeFileSync(fileOf(store, "one"), "0ne");
    const damaged = cli(dbPath, "verify", name);
    expect(damaged.code).toBe(1);
    expect(damaged.err).toContain(fileOf(store, "one"));
    fs.rmSync(custom, { recursive: true });
    fs.rmSync(store, { recursive: true });
    expect(cli(join(root, "newer", "pulso.db"), "restore", name)).toMatchObject({
      code: 0,
      out: expect.stringContaining("Warning: 2 OTA update files missing"),
    });
  }, 30_000);
});
