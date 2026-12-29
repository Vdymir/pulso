// The state of the storage, for whoever runs the server: what both files have, what is left, what is refused and until when it
// fits. It only reads counters of SQLite, the sizes of files and a few rows, because the thread that answers the apps does it.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- file sizes need synchronous node:fs.
import { statSync } from "node:fs";
import { type DB, pageBytes } from "./db.ts";
import type { Disk } from "./disk.ts";
import type { Erasures } from "./erasures.ts";
import type { Check } from "./security.ts";
import { addPaces, createStorageHistory, daysLeft, paceOf } from "./storage-growth.ts";
import { lostTelemetryAt } from "./telemetry-lost.ts";
import type { TelemetryReads } from "./telemetry-reads.ts";
import type { TelemetryWriter } from "./telemetry-writer.ts";

const sizeOf = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  } catch {
    return null;
  }
};
/** Fewer days than these are a warning, and a risk. */
const [SOON, VERY_SOON] = [21, 5];

export interface StorageOptions {
  readonly path: string;
  readonly disk: Disk;
  readonly telemetry: TelemetryReads;
  readonly writer: TelemetryWriter | null;
  readonly erasures: Erasures | null;
  readonly now: () => number;
}

export const createStorageStatus = (db: DB, { path, disk, telemetry, writer, erasures, now }: StorageOptions) => {
  const history = createStorageHistory(db, now);
  const telemetryBytes = () =>
    telemetry.read(
      (r) => pageBytes(r.db),
      () => null,
    );

  const status = () => {
    const at = now();
    const { shared, stages, refusing, lastRefused, ...volumes } = disk.status();
    const [main, side] = [pageBytes(db), telemetryBytes()];
    const written = writer?.state() ?? { problem: null, moving: null };
    const days = history.days();
    const growth = {
      database: paceOf(
        days.map((d) => ({ day: d.day, bytes: d.databaseBytes })),
        at,
      ),
      telemetry: paceOf(
        days.map((d) => ({ day: d.day, bytes: d.telemetryBytes })),
        at,
      ),
    };
    /** Until the reserve, with the pages that SQLite uses again. */
    const room = (volume: typeof volumes.database, free: number) => volume && volume.freeBytes - volume.reserveBytes + free;
    const left = (bytes: number | null, pace: typeof growth.database) => (bytes === null ? null : daysLeft(bytes, pace));
    const [freeMain, freeSide] = [main.free, side?.free ?? 0];
    const together = shared
      ? left(room(volumes.database, freeMain + freeSide), addPaces(growth.database, growth.telemetry))
      : null;
    return {
      database: { usedBytes: main.used },
      telemetry: {
        /** What is wrong when it is written tells more than what is wrong when it is read. */
        problem: written.problem ?? telemetry.problem(),
        moving: written.moving,
        lostAt: lostTelemetryAt(db, at),
        sizeBytes: sizeOf(path),
        walBytes: sizeOf(`${path}-wal`),
        usedBytes: side?.used ?? null,
      },
      disk: { shared, ...volumes, stages, refusing, lastRefused },
      growth,
      daysLeft: shared
        ? { database: together, telemetry: together }
        : {
            database: left(room(volumes.database, freeMain), growth.database),
            telemetry: left(room(volumes.telemetry, freeSide), growth.telemetry),
          },
      days,
      pendingErasures: erasures?.pending() ?? 0,
    };
  };
  return {
    status,
    /** Writes down what there is today. */
    note: () => history.note(pageBytes(db).used, telemetryBytes()?.used ?? null),
  };
};
export type StorageStatus = ReturnType<ReturnType<typeof createStorageStatus>["status"]>;

/** What needs somebody. The system page and the Security Center show the same. */
export const storageChecks = ({ telemetry, disk, daysLeft: left, pendingErasures }: StorageStatus): Check[] => {
  const { apps, telemetry: ofTelemetry } = disk.stages;
  const soonest = [left.database, left.telemetry].flatMap((d) => (d ? [d.atLeast] : [])).toSorted((a, b) => a - b)[0] ?? null;
  return [
    {
      id: "disk_reserve",
      level: apps === "full" ? "risk" : apps !== "ok" || ofTelemetry !== "ok" ? "warn" : "ok",
      data: { apps, telemetry: ofTelemetry },
    },
    ...(soonest === null
      ? []
      : [
          {
            id: "disk_days",
            level: soonest < VERY_SOON ? "risk" : soonest < SOON ? "warn" : "ok",
            data: { days: soonest },
          } as const,
        ]),
    {
      id: "telemetry_file",
      level: telemetry.problem !== null || telemetry.lostAt !== null ? "warn" : telemetry.moving !== null ? "info" : "ok",
      data: { problem: telemetry.problem, moving: telemetry.moving, lostAt: telemetry.lostAt },
    },
    ...(pendingErasures > 0 ? [{ id: "erasures_pending", level: "warn", count: pendingErasures } as const] : []),
  ];
};
