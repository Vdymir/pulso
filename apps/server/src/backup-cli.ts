/**
 * Backups from the command line. It reads the same DATABASE_PATH, PULSO_BACKUP_DIR and PULSO_OTA_DIR as the server.
 *
 *   bun src/backup-cli.ts create [--dir DIR]       copy the database, also while the server runs
 *   bun src/backup-cli.ts list [--dir DIR]         backups, newest first
 *   bun src/backup-cli.ts verify FILE              check that a backup is intact
 *   bun src/backup-cli.ts restore FILE [--force]   replace the database, with the server stopped
 *
 * FILE is a path, or the name of a file in the backup directory.
 */
import { Console, DateTime, Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a synchronous command with no Effect runtime.
import { existsSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers.
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createBackup, listBackups, lostFiles, restoreBackup, verifyBackup } from "./backup.ts";
import { checkAssets, OTA_STORE } from "./backup-ota.ts";
import { databasePath } from "./db.ts";
import { otaDirectory } from "./ota-files.ts";

const USAGE = `Usage:
  create [--dir DIR]       copy the database, also while the server runs
  list [--dir DIR]         backups, newest first
  verify FILE              check that a backup is intact
  restore FILE [--force]   replace the database, with the server stopped`;

const files = (n: number) => `${n} OTA update ${n === 1 ? "file" : "files"}`;
const size = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

const main = (args: string[], env: Record<string, string | undefined>): string[] => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { dir: { type: "string" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  const [command, name, ...extra] = positionals;
  if (values.help) return [USAGE];
  const dirOption = values.dir ?? env.PULSO_BACKUP_DIR?.trim();
  const dir = dirOption ? resolve(dirOption) : undefined;
  const needDir = () => {
    if (!dir) throw new Error("Set PULSO_BACKUP_DIR or pass --dir");
    return dir;
  };
  const needFile = () => {
    if (!name) throw new Error(`${command} needs a backup file\n${USAGE}`);
    const inDir = dir && basename(name) === name ? join(dir, name) : undefined;
    return !existsSync(name) && inDir && existsSync(inDir) ? inDir : resolve(name);
  };
  if (extra.length > 0 || (name && (command === "create" || command === "list"))) {
    throw new Error(`Too many arguments\n${USAGE}`);
  }
  switch (command) {
    case "create": {
      const dbPath = databasePath(env);
      const { path, bytes, ota } = createBackup(dbPath, needDir(), undefined, otaDirectory(env, dbPath));
      return [
        `Backup created and verified: ${path} (${size(bytes)})`,
        ...(ota.files > 0
          ? [`${files(ota.files - ota.missing)} in ${join(needDir(), OTA_STORE)}, ${ota.copied} of them new`]
          : []),
        ...(ota.missing > 0 ? [`Warning: ${lostFiles(ota.missing)}.`] : []),
      ];
    }
    case "list": {
      const backups = listBackups(needDir());
      if (backups.length === 0) return [`No backups in ${needDir()}`];
      return backups.map((f) => `${f.name}  ${DateTime.formatIso(DateTime.makeUnsafe(f.at))}  ${size(f.bytes)}`);
    }
    case "verify": {
      const file = needFile();
      verifyBackup(file);
      const ota = checkAssets(file);
      if (ota.bad.length > 0) {
        const shown = ota.bad.slice(0, 5).map((path) => `\n  ${path}`);
        throw new Error(
          `The database in ${file} is intact, but not all of its OTA update files. Missing or damaged: ${ota.bad.length} of ${ota.files}${shown.join("")}\n` +
            `If you moved the backup, copy ${OTA_STORE} next to it. Otherwise delete the damaged files: the next backup copies them again`,
        );
      }
      return [`${file} is intact${ota.files > 0 ? `, with its ${files(ota.files)}` : ""}`];
    }
    case "restore": {
      const file = needFile();
      const target = databasePath(env);
      const otaDir = otaDirectory(env, target);
      const { previous, ota } = restoreBackup(file, target, { force: values.force ?? false, otaDir });
      return [
        `Restored ${file} to ${target}`,
        ...(previous ? [`The previous database is at ${previous}. Delete it when you no longer need it.`] : []),
        ...(ota.copied > 0 ? [`Copied ${files(ota.copied)} to ${otaDir}`] : []),
        ...(ota.missing > 0
          ? [
              `Warning: ${files(ota.missing)} missing. Apps cannot download the updates that need them. Copy the ${OTA_STORE} folder ` +
                "of the backup next to it and restore again, or publish the updates again from their exports.",
            ]
          : []),
        "Start Pulso, then review Access: members and API tokens removed after the backup are back.",
      ];
    }
    default:
      throw new Error(command ? `Unknown command: ${command}\n${USAGE}` : USAGE);
  }
};

try {
  for (const line of main(process.argv.slice(2), process.env)) Effect.runSync(Console.log(line));
} catch (error) {
  Effect.runSync(Console.error(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
