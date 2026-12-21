/**
 * Backups from the command line. It reads the same DATABASE_PATH and PULSO_BACKUP_DIR as the server.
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
import { createBackup, listBackups, restoreBackup, verifyBackup } from "./backup.ts";
import { databasePath } from "./db.ts";

const USAGE = `Usage:
  create [--dir DIR]       copy the database, also while the server runs
  list [--dir DIR]         backups, newest first
  verify FILE              check that a backup is intact
  restore FILE [--force]   replace the database, with the server stopped`;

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
      const file = createBackup(databasePath(env), needDir());
      return [`Backup created and verified: ${file.path} (${size(file.bytes)})`];
    }
    case "list": {
      const files = listBackups(needDir());
      if (files.length === 0) return [`No backups in ${needDir()}`];
      return files.map((f) => `${f.name}  ${DateTime.formatIso(DateTime.makeUnsafe(f.at))}  ${size(f.bytes)}`);
    }
    case "verify": {
      const file = needFile();
      verifyBackup(file);
      return [`${file} is intact`];
    }
    case "restore": {
      const file = needFile();
      const target = databasePath(env);
      const { previous } = restoreBackup(file, target, { force: values.force ?? false });
      return [
        `Restored ${file} to ${target}`,
        ...(previous ? [`The previous database is at ${previous}. Delete it when you no longer need it.`] : []),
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
