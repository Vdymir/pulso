// Notices a file of the telemetry that is no longer there. The next one begins empty, and somebody has to know why.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- looks at a file before SQLite would create it.
import { existsSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers.
import { dirname, resolve } from "node:path";
import type { DB } from "./db.ts";
import { TELEMETRY_USED } from "./erasure-tables.ts";
import { hasOldTelemetry } from "./telemetry-move.ts";
import { DAY } from "./util.ts";

const LOST = "telemetry_lost_at";
/** How long the checks tell it. */
const SHOWN_MS = 7 * DAY;

/** Whether something was, at some time, in the file. */
export const telemetryUsed = (db: DB) =>
  db.prepare("SELECT 1 FROM server_state WHERE key = ?").get(TELEMETRY_USED) !== undefined || hasOldTelemetry(db);

/** Whether the file was there before and is not now. Asked before anything creates it, and written down for the checks. */
export const noticeLostTelemetry = (db: DB, path: string, at: number): boolean => {
  // Without its folder nothing is created, and the state of the telemetry already says so.
  if (!telemetryUsed(db) || existsSync(path) || !existsSync(dirname(resolve(path))) || hasOldTelemetry(db)) return false;
  db.prepare("INSERT OR REPLACE INTO server_state (key, value) VALUES (?, ?)").run(LOST, String(at));
  return true;
};
/** When it was lost, if that was in the last days. */
export const lostTelemetryAt = (db: DB, now: number): number | null => {
  const row = db.prepare("SELECT value FROM server_state WHERE key = ?").get(LOST) as { value: string } | undefined;
  return row && now - Number(row.value) < SHOWN_MS ? Number(row.value) : null;
};
