// The telemetry of the backends is a second file, which a backup only has when somebody asks for it.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests inspect and damage real files.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBackup, createBackups, listBackups, parseBackupConfig, pruneBackups, restoreBackup } from "../src/backup.ts";
import { openDb } from "../src/db.ts";
import { openTelemetry } from "../src/telemetry-file.ts";
import { makeOld } from "./helpers/old-telemetry.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 21, 16, 0, 0);
let root: string, dbPath: string, telemetry: string, dir: string;

/** Both files say how many rows they have. */
const apps = (path = dbPath) => {
  const db = openDb(path);
  const { n } = db.prepare("SELECT COUNT(*) n FROM apps").get() as { n: number };
  db.close();
  return n;
};
const addApp = () => {
  const db = openDb(dbPath);
  db.exec(
    "INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) SELECT hex(randomblob(4)), 'A', hex(randomblob(4)), 'rc', 0",
  );
  db.close();
};
const sources = (path = telemetry) => {
  const db = openTelemetry(path);
  const { n } = db.prepare("SELECT COUNT(*) n FROM backend_sources").get() as { n: number };
  db.close();
  return n;
};
const addSource = () => {
  const db = openTelemetry(telemetry);
  db.exec(
    "INSERT INTO backend_sources (app_id, environment, service, first_seen, last_seen) VALUES ('a', 'production', hex(randomblob(4)), 0, 0)",
  );
  db.close();
};
const create = (at = T0, file: string | null = telemetry) => createBackup(dbPath, dir, at, undefined, file);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "pulso-backup-telemetry-")));
  [dbPath, telemetry, dir] = [join(root, "pulso.db"), join(root, "pulso-telemetry.db"), join(root, "backups")];
  addApp();
  addSource();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("a backup", () => {
  it("leaves it out unless the operator asks for it", () => {
    expect(parseBackupConfig({ PULSO_BACKUP_DIR: "/b" })).not.toHaveProperty("telemetry");
    expect(parseBackupConfig({ PULSO_BACKUP_DIR: "/b", PULSO_BACKUP_TELEMETRY: " On " })).toMatchObject({ telemetry: true });
    expect(() => parseBackupConfig({ PULSO_BACKUP_DIR: "/b", PULSO_BACKUP_TELEMETRY: "yes" })).toThrow("on or off");
    expect(create(T0, null)).toMatchObject({ telemetry: null, telemetryBytes: null });
    expect(fs.readdirSync(dir)).toEqual(["pulso-20261221T160000Z.db"]);
  });

  it("has it next to the database, private, and both go together", () => {
    const { telemetry: copy } = create();
    expect(copy).toMatchObject({ path: join(dir, "pulso-20261221T160000Z-telemetry.db"), problem: null });
    expect(fs.statSync(copy!.path!).mode & 0o777).toBe(0o600);
    expect(sources(copy!.path!)).toBe(1);
    for (const end of ["-wal", "-shm"]) fs.rmSync(copy!.path! + end, { force: true });
    create(T0 + HOUR);
    expect(listBackups(dir).map((f) => f.telemetryBytes)).toEqual([expect.any(Number), expect.any(Number)]);
    pruneBackups(dir, 1, T0 + HOUR);
    expect(fs.readdirSync(dir).toSorted()).toEqual(["pulso-20261221T170000Z-telemetry.db", "pulso-20261221T170000Z.db"]);
  });

  it("is still one when the telemetry cannot be copied, and says so", async () => {
    for (const [content, says] of [
      [null, "does not exist"],
      ["not a database ".repeat(1_000), "not a database"],
    ] as const) {
      for (const end of ["", "-wal", "-shm"]) fs.rmSync(telemetry + end, { force: true });
      if (content) fs.writeFileSync(telemetry, content);
      const backup = create();
      expect(apps(backup.path)).toBe(1);
      expect(backup.telemetry).toMatchObject({ path: null, problem: expect.stringContaining(says) });
    }
    const backups = createBackups(dbPath, { dir, intervalMs: HOUR, keep: 9, telemetry: true }, { now: () => T0 + 2 * HOUR });
    expect(await backups.tick()).toMatchObject({ ok: true });
    expect(backups.status()).toMatchObject({ state: "incomplete", error: { message: expect.stringContaining("not copied") } });
  });
});

describe("a restore", () => {
  /** What was added after the backup. */
  const later = () => {
    addApp();
    addSource();
  };
  const restore = (path: string, more: Parameters<typeof restoreBackup>[2] = {}) =>
    restoreBackup(path, dbPath, { at: T0, ...more });

  it("without telemetry in the backup leaves the one that there is", () => {
    const { path } = create(T0, null);
    later();
    expect(restore(path).telemetry).toEqual({ state: "kept", previous: null });
    expect([apps(), sources()]).toEqual([1, 2]);
  });

  it("with it brings both, and keeps the ones that it replaces", () => {
    const { path } = create();
    later();
    const { previous, telemetry: done } = restore(path);
    expect(done).toEqual({ state: "restored", previous: `${telemetry}.before-restore-20261221T160000Z` });
    expect([apps(), sources(), apps(previous!), sources(done.previous!)]).toEqual([1, 1, 2, 2]);
  });

  it("brings only the database when it is told to", () => {
    const { path } = create();
    later();
    expect(restore(path, { withoutTelemetry: true }).telemetry.state).toBe("kept");
    expect([apps(), sources()]).toEqual([1, 2]);
  });

  it("on an empty server, and to another disk", () => {
    const { path } = create();
    const [to, file] = [join(root, "new", "pulso.db"), join(root, "disk", "t.db")];
    expect(() => restoreBackup(path, to, { telemetryFile: file })).toThrow("--without-telemetry");
    expect(fs.existsSync(to)).toBe(false);
    fs.mkdirSync(join(root, "disk"));
    expect(restoreBackup(path, to, { telemetryFile: file }).telemetry).toEqual({ state: "restored", previous: null });
    expect([apps(to), sources(file)]).toEqual([1, 1]);
    expect(restoreBackup(create(T0 + HOUR, null).path, join(root, "third.db")).telemetry.state).toBe("none");
  });

  it("changes nothing when the telemetry of the backup is damaged", () => {
    const { path, telemetry: copy } = create();
    later();
    fs.writeFileSync(copy!.path!, "damaged ".repeat(1_000));
    expect(() => restore(path)).toThrow("--without-telemetry");
    expect([apps(), sources()]).toEqual([2, 2]);
    expect(fs.readdirSync(root).filter((f) => f.includes("partial") || f.includes("before"))).toEqual([]);
    expect(restore(path, { withoutTelemetry: true }).telemetry.state).toBe("kept");
  });

  it("of a backup from before the file has it inside, so the one that there is makes room", () => {
    const old = openTelemetry(telemetry);
    const db = openDb(dbPath);
    old.prepare("UPDATE backend_sources SET app_id = ?").run((db.prepare("SELECT id FROM apps").get() as { id: string }).id);
    makeOld(db, old);
    db.close();
    old.close();
    const { path } = create(T0, null);
    addSource();
    const { telemetry: done } = restore(path);
    expect(done.state).toBe("replaced_by_backup");
    expect(fs.existsSync(telemetry)).toBe(false);
    expect(sources(done.previous!)).toBe(2);
  });
});

it("says in the command line what happened to it", () => {
  const cli = (env: Record<string, string>, ...args: string[]) => {
    const run = Bun.spawnSync(["bun", fileURLToPath(new URL("../src/backup-cli.ts", import.meta.url)), ...args], {
      env: { ...process.env, DATABASE_PATH: dbPath, PULSO_BACKUP_DIR: dir, ...env },
    });
    return run.stdout.toString() + run.stderr.toString();
  };
  expect(cli({}, "create")).toContain("Without the telemetry");
  expect(cli({ PULSO_BACKUP_TELEMETRY: "on" }, "create")).toContain("With the telemetry");
  const newest = listBackups(dir)[0]!.name;
  expect(cli({}, "list").split("\n")[0]).toContain("of telemetry");
  expect(cli({}, "verify", newest)).toContain("so is its telemetry");
  expect(cli({}, "restore", newest)).toContain("Restored the telemetry");
  const other = { DATABASE_PATH: join(root, "other.db") };
  expect(cli(other, "restore", newest, "--without-telemetry")).toContain("There is no telemetry");
  // Six starts of Bun, which a slow machine makes in some seconds.
}, 20_000);
