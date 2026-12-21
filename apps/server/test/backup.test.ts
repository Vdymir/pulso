import { afterEach, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests inspect and damage real files.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.ts";
import {
  createBackup,
  createBackups,
  listBackups,
  parseBackupConfig,
  pruneBackups,
  restoreBackup,
  verifyBackup,
  type WorkerJob,
  type WorkerResult,
} from "../src/backup.ts";
import { type DB, openDb } from "../src/db.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 21, 16, 0, 0);
const CLI = fileURLToPath(new URL("../src/backup-cli.ts", import.meta.url));

let root: string;
let dbPath: string;
let dir: string;
let db: DB | undefined;

const addApp = (target: DB, id: string) =>
  target
    .prepare("INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, id, `pk_${id}`, `rc_${id}`, T0);
const appsIn = (path: string) => {
  const copy = openDb(path);
  try {
    return (copy.prepare("SELECT id FROM apps ORDER BY id").all() as { id: string }[]).map((a) => a.id);
  } finally {
    copy.close();
  }
};
const stop = () => {
  db?.close();
  db = undefined;
};

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "pulso-backup-"));
  dbPath = join(root, "pulso.db");
  dir = join(root, "backups");
  db = openDb(dbPath);
  addApp(db, "one");
});
afterEach(() => {
  stop();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("configuration", () => {
  it("is off without a directory and has defaults with one", () => {
    expect(parseBackupConfig({})).toBeNull();
    expect(parseBackupConfig({ PULSO_BACKUP_DIR: " ", PULSO_BACKUP_KEEP: "nonsense" })).toBeNull();
    expect(parseBackupConfig({ PULSO_BACKUP_DIR: "/b", PULSO_BACKUP_INTERVAL_HOURS: "", PULSO_BACKUP_KEEP: "" })).toEqual({
      dir: "/b",
      intervalMs: 24 * HOUR,
      keep: 7,
    });
  });

  it("rejects values that would lose backups instead of guessing", () => {
    for (const keep of ["0", "-1", "1.5", "all"]) {
      expect(() => parseBackupConfig({ PULSO_BACKUP_DIR: "/b", PULSO_BACKUP_KEEP: keep })).toThrow("PULSO_BACKUP_KEEP");
    }
    expect(() => parseBackupConfig({ PULSO_BACKUP_DIR: "/b", PULSO_BACKUP_INTERVAL_HOURS: "0" })).toThrow("INTERVAL_HOURS");
  });
});

describe("create", () => {
  it("copies data that is still in the WAL, while another connection is writing", () => {
    db!.exec("BEGIN IMMEDIATE");
    addApp(db!, "uncommitted");
    const file = createBackup(dbPath, dir, T0);
    db!.exec("COMMIT");
    expect(file.name).toBe("pulso-20261221T160000Z.db");
    expect(fs.readdirSync(dir)).toEqual([file.name]);
    expect(appsIn(file.path)).toEqual(["one"]);
  });

  it("keeps the files private", () => {
    const file = createBackup(dbPath, dir, T0);
    expect(fs.statSync(file.path).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("never replaces a backup taken in the same second", () => {
    const names = [createBackup(dbPath, dir, T0), createBackup(dbPath, dir, T0)].map((f) => f.name);
    expect(names).toEqual(["pulso-20261221T160000Z.db", "pulso-20261221T160001Z.db"]);
  });

  it("copies a database whose server stopped cleanly", () => {
    stop();
    expect(fs.readdirSync(root)).toEqual(["pulso.db"]);
    expect(appsIn(createBackup(dbPath, dir, T0).path)).toEqual(["one"]);
  });

  it("copies a database whose server was killed", () => {
    // Copy the files of an open database: the WAL holds the data and nobody checkpointed it.
    const crashed = join(root, "crashed.db");
    fs.writeFileSync(crashed, fs.readFileSync(dbPath));
    fs.writeFileSync(`${crashed}-wal`, fs.readFileSync(`${dbPath}-wal`));
    expect(appsIn(createBackup(crashed, dir, T0).path)).toEqual(["one"]);
  });

  it("leaves nothing behind when it fails", () => {
    const bad = join(root, "bad.db");
    fs.writeFileSync(bad, "not a database ".repeat(1000));
    expect(() => createBackup(bad, dir, T0)).toThrow();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(() => createBackup(join(root, "missing.db"), dir, T0)).toThrow("does not exist");
  });
});

describe("verify", () => {
  it("rejects damaged files and databases of other programs", () => {
    for (let i = 0; i < 500; i++) addApp(db!, `app-${i}`);
    const { path } = createBackup(dbPath, dir, T0);
    verifyBackup(path);
    const bytes = fs.readFileSync(path);
    const damaged = join(root, "damaged.db");
    fs.writeFileSync(damaged, bytes.subarray(0, bytes.length / 2));
    expect(() => verifyBackup(damaged)).toThrow("cannot be used");
    const other = join(root, "other.db");
    fs.writeFileSync(other, "");
    expect(() => verifyBackup(other)).toThrow("not a Pulso database");
  });
});

describe("prune", () => {
  it("deletes the oldest backups and never other files", () => {
    for (let i = 0; i < 4; i++) createBackup(dbPath, dir, T0 + i * HOUR);
    const others = ["pulso.db", "notes.txt", "pulso-20261221T160000Z.db.bak", "my-pulso-20200101T000000Z.db"];
    for (const name of others) fs.writeFileSync(join(dir, name), "x");
    expect(pruneBackups(dir, 2, T0)).toEqual(["pulso-20261221T170000Z.db", "pulso-20261221T160000Z.db"]);
    expect(listBackups(dir).map((f) => f.at)).toEqual([T0 + 3 * HOUR, T0 + 2 * HOUR]);
    for (const name of others) expect(fs.existsSync(join(dir, name))).toBe(true);
  });

  it("removes what an interrupted run left, but not one that is still running", () => {
    createBackup(dbPath, dir, T0);
    const partial = (id: string) => join(dir, `.pulso-partial-${id}-_00`);
    for (const id of ["aaaaaaaa", "bbbbbbbb"]) {
      fs.mkdirSync(partial(id));
      fs.writeFileSync(join(partial(id), "pulso-20261220T160000Z.db"), "x");
    }
    fs.utimesSync(partial("aaaaaaaa"), T0 / 1000 - 2 * 86_400, T0 / 1000 - 2 * 86_400);
    fs.utimesSync(partial("bbbbbbbb"), T0 / 1000, T0 / 1000);
    pruneBackups(dir, 7, T0);
    expect(fs.existsSync(partial("aaaaaaaa"))).toBe(false);
    expect(fs.existsSync(partial("bbbbbbbb"))).toBe(true);
  });
});

describe("restore", () => {
  it("brings the data back and keeps the replaced database", () => {
    const file = createBackup(dbPath, dir, T0);
    addApp(db!, "two");
    stop();
    const { previous } = restoreBackup(file.path, dbPath, { at: T0 });
    expect(previous).toEndWith("pulso.db.before-restore-20261221T160000Z");
    expect(appsIn(dbPath)).toEqual(["one"]);
    expect(appsIn(previous!)).toEqual(["one", "two"]);
    expect(fs.existsSync(file.path)).toBe(true);
    expect(fs.readdirSync(root).filter((name) => name.includes("partial"))).toEqual([]);
  });

  it("refuses while Pulso has the database open, even with force", () => {
    const file = createBackup(dbPath, dir, T0);
    addApp(db!, "two");
    for (const force of [false, true]) {
      expect(() => restoreBackup(file.path, dbPath, { force })).toThrow("Stop Pulso");
    }
    addApp(db!, "three");
    stop();
    expect(appsIn(dbPath)).toEqual(["one", "three", "two"]);
    expect(fs.readdirSync(root).sort()).toEqual(["backups", "pulso.db"]);
  }, 10_000);

  it("does not touch the database when the backup is damaged", () => {
    stop();
    const bad = join(root, "bad.db");
    fs.writeFileSync(bad, "not a database ".repeat(1000));
    expect(() => restoreBackup(bad, dbPath)).toThrow("bad.db cannot be used");
    expect(appsIn(dbPath)).toEqual(["one"]);
    expect(fs.readdirSync(root).filter((name) => /partial|before-restore/.test(name))).toEqual([]);
  });

  it("replaces an unreadable database only with force", () => {
    const file = createBackup(dbPath, dir, T0);
    stop();
    fs.writeFileSync(dbPath, "not a database ".repeat(1000));
    fs.writeFileSync(`${dbPath}-wal`, "stale");
    expect(() => restoreBackup(file.path, dbPath, { at: T0 })).toThrow("--force");
    const { previous } = restoreBackup(file.path, dbPath, { force: true, at: T0 });
    expect(fs.existsSync(previous!)).toBe(true);
    expect(appsIn(dbPath)).toEqual(["one"]);
  });

  it("works on a new server and follows symbolic links", () => {
    const file = createBackup(dbPath, dir, T0);
    const fresh = join(root, "new", "pulso.db");
    expect(restoreBackup(file.path, fresh).previous).toBeNull();
    expect(appsIn(fresh)).toEqual(["one"]);
    addApp(db!, "two");
    stop();
    const link = join(root, "link.db");
    fs.symlinkSync(dbPath, link);
    restoreBackup(file.path, link);
    expect(appsIn(dbPath)).toEqual(["one"]);
    expect(() => restoreBackup(dbPath, link)).toThrow("same file");
  });
});

describe("schedule", () => {
  const ok = (job: WorkerJob): WorkerResult => ({ ok: true, file: createBackup(job.dbPath, job.dir, job.at), removed: [] });

  it("runs in a worker, rotates and survives restarts without repeating", async () => {
    let clock = T0;
    const config = { dir, intervalMs: 24 * HOUR, keep: 2 };
    const first = createBackups(dbPath, config, { now: () => clock });
    expect(first.status().state).toBe("pending");
    expect(await first.tick()).toMatchObject({ ok: true, file: { at: T0 } });
    expect(first.status()).toMatchObject({ state: "ok", last: { at: T0 }, error: null });

    clock += 23 * HOUR;
    const restarted = createBackups(dbPath, config, { now: () => clock });
    expect(await restarted.tick()).toBeNull();
    clock += HOUR;
    expect(await restarted.tick()).toMatchObject({ ok: true, removed: [] });
    clock += 24 * HOUR;
    expect(await restarted.tick()).toMatchObject({ ok: true, removed: ["pulso-20261221T160000Z.db"] });
    expect(listBackups(dir)).toHaveLength(2);
  });

  it("reports failures, keeps the good backups and retries after an hour", async () => {
    let clock = T0;
    let broken = false;
    let runs = 0;
    const backups = createBackups(
      dbPath,
      { dir, intervalMs: HOUR, keep: 1 },
      {
        now: () => clock,
        run: async (job) => {
          runs++;
          return broken ? { ok: false, message: "disk full" } : ok(job);
        },
      },
    );
    await backups.tick();
    broken = true;
    clock += HOUR;
    expect(await backups.tick()).toEqual({ ok: false, message: "disk full" });
    expect(backups.status()).toMatchObject({ state: "failed", last: { at: T0 }, error: { message: "disk full" } });
    clock += 60_000;
    expect(await backups.tick()).toBeNull();
    clock += HOUR;
    broken = false;
    await backups.tick();
    expect(runs).toBe(3);
    expect(backups.status().state).toBe("ok");
    clock += 3 * HOUR;
    expect(backups.status().state).toBe("stale");
  });

  it("reports a real failure from the worker", async () => {
    fs.writeFileSync(dir, "a file where the directory should be");
    const backups = createBackups(dbPath, { dir, intervalMs: HOUR, keep: 1 }, { now: () => T0 });
    expect(await backups.tick()).toMatchObject({ ok: false });
    expect(backups.status().state).toBe("failed");
  });

  it("does nothing when backups are off", async () => {
    const backups = createBackups(dbPath, null);
    expect(await backups.tick()).toBeNull();
    expect(backups.status().state).toBe("off");
  });
});

describe("Security Center", () => {
  const check = async (state?: "off" | "pending" | "ok" | "stale" | "failed") => {
    const app = createApp(db!, {
      adminToken: "adm_test",
      publicUrl: "https://example.invalid",
      ...(state
        ? {
            backupStatus: () => ({
              state,
              last: { at: T0, bytes: 1 },
              error: state === "failed" ? { at: T0, message: "disk full" } : null,
            }),
          }
        : {}),
    });
    const res = await app.request("/api/security", { headers: { authorization: "Bearer adm_test" } });
    const body = (await res.json()) as { checks: { id: string; level: string; data: unknown }[] };
    return body.checks.find((c) => c.id === "backups")!;
  };

  it("warns about failed and stale backups, and only notes missing ones", async () => {
    expect(await check()).toMatchObject({ level: "info", data: { state: "off", lastAt: null } });
    expect(await check("pending")).toMatchObject({ level: "info" });
    expect(await check("ok")).toMatchObject({ level: "ok", data: { lastAt: T0 } });
    expect(await check("stale")).toMatchObject({ level: "warn" });
    expect(await check("failed")).toMatchObject({ level: "warn", data: { state: "failed", error: "disk full" } });
  });
});

describe("command line", () => {
  const cli = (...args: string[]) => {
    const run = Bun.spawnSync(["bun", CLI, ...args], { env: { ...process.env, DATABASE_PATH: dbPath, PULSO_BACKUP_DIR: dir } });
    return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
  };

  it("creates, lists, verifies and restores by name", () => {
    expect(cli("list").out).toContain("No backups");
    expect(cli("create")).toMatchObject({ code: 0, out: expect.stringContaining("created and verified") });
    const [file] = listBackups(dir);
    expect(cli("list").out).toContain(file!.name);
    expect(cli("verify", file!.name)).toMatchObject({ code: 0 });
    addApp(db!, "two");
    expect(cli("restore", file!.name)).toMatchObject({ code: 1, err: expect.stringContaining("Stop Pulso") });
    stop();
    expect(cli("restore", file!.name)).toMatchObject({ code: 0, out: expect.stringContaining("previous database") });
    expect(appsIn(dbPath)).toEqual(["one"]);
  }, 20_000);

  it("explains wrong usage", () => {
    for (const args of [[], ["nope"], ["restore"], ["restore", "missing.db"], ["create", "extra"], ["list", "--bogus"]]) {
      const { code, err } = cli(...args);
      expect(code).toBe(1);
      expect(err).not.toContain("    at ");
    }
  }, 20_000);
});
