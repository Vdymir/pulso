// The space that is left on the disks of the two databases, and what is refused when it runs out.
//
// SQLite needs room to do anything, even to delete. So some is kept, the reserve, and what matters least stops first: logs
// under `error`, then all logs and traces, and only when the reserve is all that is left, what the apps send. They keep it and
// send it again. It looks at the disk every few seconds, and never for each request.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the space of a volume needs synchronous node:fs.
import { existsSync, statfsSync, statSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers.
import { dirname, resolve } from "node:path";
import { isDiskError } from "./telemetry-file.ts";

/** What the disk has room for. `telemetry_off` takes no logs or traces, and with `full` the apps have to wait too. */
export type DiskStage = "ok" | "errors_only" | "telemetry_off" | "full";
export interface Volume {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

const MIB = 1_048_576;
const DEFAULT_RESERVE = 256 * MIB;
/** Of a small volume, where the default would be too much. */
const RESERVE_SHARE = 0.05;
const LOOK_MS = 5_000;
/** After a write found no room, although the volume says that there is some, such as with a quota. */
const FAILED_MS = 15_000;
/** Something comes back only when there is this much more than what stopped it, so that it does not come and go. */
const MARGIN = 1.1;

/** PULSO_DISK_RESERVE_MB: megabytes that are kept free, 0 for none, or null for the default. */
export const parseReserve = (text: string | undefined): number | null => {
  const value = text?.trim();
  if (!value) return null;
  const megabytes = Number(value);
  if (!Number.isInteger(megabytes) || megabytes < 0 || megabytes > 1_000_000)
    throw new Error("PULSO_DISK_RESERVE_MB must be a whole number from 0 to 1000000");
  return megabytes * MIB;
};

/** The file, which may be a link to another disk, or its folder before it is there. */
const placeOf = (file: string) => (existsSync(file) ? file : dirname(resolve(file)));
/** The volume of a file. Null when it cannot be read. */
export const volumeOf = (file: string): Volume | null => {
  try {
    const { bavail, blocks, bsize } = statfsSync(placeOf(file));
    return { freeBytes: bavail * bsize, totalBytes: blocks * bsize };
  } catch {
    return null;
  }
};
const sameVolume = (a: string, b: string) => {
  try {
    return statSync(placeOf(a)).dev === statSync(placeOf(b)).dev;
  } catch {
    return false;
  }
};

export interface DiskOptions {
  /** The files, or null for databases in memory, which never run out. */
  readonly database: string | null;
  readonly telemetry: string | null;
  readonly reserveBytes?: number | null;
  /** Milliseconds that never go back. */
  readonly elapsed?: () => number;
  readonly now?: () => number;
  /** Reads a volume. Injected by tests. */
  readonly read?: (file: string) => Volume | null;
}

export const createDisk = ({
  database,
  telemetry,
  reserveBytes = null,
  elapsed = () => performance.now(),
  now = () => 0,
  read = volumeOf,
}: DiskOptions) => {
  const shared = database !== null && telemetry !== null && sameVolume(database, telemetry);
  let volumes: { database: Volume | null; telemetry: Volume | null } = { database: null, telemetry: null };
  let lookedAt = Number.NEGATIVE_INFINITY;
  const failedAt = { database: Number.NEGATIVE_INFINITY, telemetry: Number.NEGATIVE_INFINITY };
  let current: { telemetry: DiskStage; apps: DiskStage } = { telemetry: "ok", apps: "ok" };
  /** What the apps could not send. Only here: with a full disk there is no place to write it. */
  let refusing: { since: number; requests: number } | null = null;
  let last: { from: number; to: number; requests: number } | null = null;

  const reserveOf = (volume: Volume) => reserveBytes ?? Math.min(DEFAULT_RESERVE, Math.floor(volume.totalBytes * RESERVE_SHARE));
  const stageOf = (volume: Volume | null, before: DiskStage): DiskStage => {
    if (!volume) return "ok";
    const reserve = reserveOf(volume);
    const under = (times: number, stopped: boolean) => volume.freeBytes < reserve * times * (stopped ? MARGIN : 1);
    if (under(1, before === "full")) return "full";
    if (under(2, before === "full" || before === "telemetry_off")) return "telemetry_off";
    return under(3, before !== "ok") ? "errors_only" : "ok";
  };

  const look = () => {
    const at = elapsed();
    if (at - lookedAt >= LOOK_MS) {
      lookedAt = at;
      const first = database === null ? null : read(database);
      volumes = { database: first, telemetry: shared ? first : telemetry === null ? null : read(telemetry) };
      current = { apps: stageOf(volumes.database, current.apps), telemetry: stageOf(volumes.telemetry, current.telemetry) };
    }
    const failed = (which: "database" | "telemetry") => at - failedAt[which] < FAILED_MS;
    const apps: DiskStage = failed("database") ? "full" : current.apps;
    const ofTelemetry: DiskStage = failed("telemetry") || (shared && apps === "full") ? "full" : current.telemetry;
    if (apps !== "full" && refusing) {
      last = { from: refusing.since, to: now(), requests: refusing.requests };
      refusing = null;
    }
    return { apps, telemetry: ofTelemetry };
  };

  return {
    /** What there is room for in the file of the telemetry. */
    stage: () => look().telemetry,
    /** Whether what an app sends has no place now. Each true counts as one request that has to wait. */
    refuses: (): boolean => {
      if (look().apps !== "full") return false;
      refusing ??= { since: now(), requests: 0 };
      refusing.requests++;
      return true;
    },
    /** Whether the error is of a disk without room. Then nothing more is tried for some seconds. */
    failed: (error: unknown, which: "database" | "telemetry" = "database"): boolean => {
      if (!isDiskError(error)) return false;
      failedAt[which] = elapsed();
      return true;
    },
    /** The same, when somebody else already knows it. */
    failedNow: (which: "database" | "telemetry") => void (failedAt[which] = elapsed()),
    status: () => {
      const { apps, telemetry: ofTelemetry } = look();
      const shown = (volume: Volume | null) => volume && { ...volume, reserveBytes: reserveOf(volume) };
      return {
        shared,
        database: shown(volumes.database),
        telemetry: shown(volumes.telemetry),
        stages: { apps, telemetry: ofTelemetry },
        refusing,
        lastRefused: last,
      };
    },
  };
};
export type Disk = ReturnType<typeof createDisk>;
