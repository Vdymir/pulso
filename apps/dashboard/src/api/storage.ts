// What the files of the server take and what is left (storage.ts and storage-report.ts in apps/server/src).

/** What a disk has room for: everything, only error logs, no telemetry of backends, or nothing. */
export type DiskStage = "ok" | "errors_only" | "telemetry_off" | "full";
export interface StorageVolume {
  freeBytes: number;
  totalBytes: number;
  /** What Pulso leaves free. */
  reserveBytes: number;
}
/** Bytes a day, from the slowest to the fastest of the readings. */
export interface StoragePace {
  low: number;
  high: number;
}
export interface DaysLeft {
  atLeast: number;
  /** Null when it may never fill. */
  atMost: number | null;
}

/** `storage` of GET /api/system. A size is null when the server cannot read it. */
export interface StorageStatus {
  database: { usedBytes: number };
  /** The spans and logs of the backends, in their own file. */
  telemetry: {
    /** Such as "no_folder" or "corrupt". A newer server may send ones this dashboard does not know. */
    problem: string | null;
    /** Rows that an upgrade still has to move, or null. */
    moving: number | null;
    /** When its file was missing and a new one began. */
    lostAt: number | null;
    sizeBytes: number | null;
    walBytes: number | null;
    usedBytes: number | null;
  };
  disk: {
    /** Both files are on the same volume. */
    shared: boolean;
    database: StorageVolume | null;
    telemetry: StorageVolume | null;
    stages: { apps: DiskStage; telemetry: DiskStage };
    /** What the apps have to send again, while there is no space. */
    refusing: { since: number; requests: number } | null;
    lastRefused: { from: number; to: number; requests: number } | null;
  };
  /** Null until there are readings of enough days. */
  growth: { database: StoragePace | null; telemetry: StoragePace | null };
  daysLeft: { database: DaysLeft | null; telemetry: DaysLeft | null };
  /** One reading per UTC day, oldest first. */
  days: { day: number; databaseBytes: number; telemetryBytes: number | null }[];
  pendingErasures: number;
}

export interface StorageShare {
  /** Such as "events" or "spans". */
  kind: string;
  bytes: number;
  rows: number;
  /** Null for what belongs to no app. */
  apps: { id: string | null; name: string | null; bytes: number; rows: number }[];
}
/** What GET /api/system/storage returns. The sizes are estimates. */
export interface StorageReport {
  computedAt: number;
  database: StorageShare[];
  /** Null when its file cannot be read. */
  telemetry: StorageShare[] | null;
}
