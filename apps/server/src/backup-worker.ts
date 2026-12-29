// Worker thread for scheduled backups. See backup.ts.
import { createBackup, pruneBackups, type WorkerJob, type WorkerResult } from "./backup.ts";

declare const self: Worker;

self.onmessage = (event: MessageEvent<WorkerJob>) => {
  const { dbPath, otaDir, dir, keep, at, telemetry } = event.data;
  let result: WorkerResult;
  try {
    const file = createBackup(dbPath, dir, at, otaDir, telemetry);
    result = { ok: true, file, removed: pruneBackups(dir, keep, at) };
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(result);
};
