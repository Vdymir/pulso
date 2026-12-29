// Reads the file of the telemetry, for the thread that answers and for the query workers. When it cannot be read, what is about
// the apps goes on without it, and what is only about the backends says so.
import type { BackendCredentials } from "./backend-credentials.ts";
import type { BackendConfig, LogConfig } from "./backend-limits.ts";
import { type BackendLinks, createBackendLinks } from "./backend-links.ts";
import { type BackendLogLinks, createBackendLogLinks } from "./backend-log-links.ts";
import { createBackendLogReport } from "./backend-log-report.ts";
import { createLogSources, type LogSources } from "./backend-log-status.ts";
import { createBackendTraceReport } from "./backend-trace-report.ts";
import { createSpanSources, type SpanSources } from "./backend-traces.ts";
import type { DB } from "./db.ts";
import { openTelemetryReader, problemOf, type TelemetryProblem } from "./telemetry-file.ts";

/** How long it waits before it tries to open the file again. */
const RETRY_MS = 5_000;

export interface TelemetryReadsOptions {
  /** Where the file is. A database that is already open is for the ones in memory. */
  readonly from: string | (() => DB | null);
  /** Why that database is not open. */
  readonly why?: () => TelemetryProblem | null;
  readonly credentials: BackendCredentials;
  readonly backend: BackendConfig;
  readonly backendLogs: LogConfig;
  readonly now: () => number;
}

export const createTelemetryReads = ({ from, why, credentials, backend, backendLogs, now }: TelemetryReadsOptions) => {
  const build = (db: DB) => ({
    db,
    links: createBackendLinks(db),
    logLinks: createBackendLogLinks(db),
    traceReport: createBackendTraceReport(db, { days: backend.days, now }),
    logReport: createBackendLogReport(db, { days: backendLogs.days, now }),
    spanSources: createSpanSources(db, { credentials, maxBytes: backend.megabytes * 1_000_000 }),
    logSources: createLogSources(db, { credentials, maxBytes: backendLogs.megabytes * 1_000_000 }),
  });
  type Reader = ReturnType<typeof build>;
  let open: Reader | null = null;
  let problem: TelemetryProblem | null = null;
  let triedAt = Number.NEGATIVE_INFINITY;
  let misses = 0;

  const reader = (): Reader | null => {
    if (typeof from === "function") {
      const db = from();
      if (db !== open?.db) open = db && build(db);
      problem = open ? null : (why?.() ?? "failed");
      return open;
    }
    if (open || performance.now() - triedAt < RETRY_MS) return open;
    triedAt = performance.now();
    let db: DB | undefined;
    try {
      db = openTelemetryReader(from);
      open = build(db);
      problem = null;
    } catch (error) {
      db?.close();
      problem = problemOf(error) ?? "failed";
    }
    return open;
  };
  /** Reads something, or gives `otherwise` when the file cannot be read. Any other error goes on. */
  const read = <T>(what: (reader: Reader) => T, otherwise: () => T): T => {
    const current = reader();
    misses++;
    if (!current) return otherwise();
    try {
      const result = what(current);
      misses--;
      return result;
    } catch (error) {
      const found = problemOf(error);
      if (found === null) throw error;
      problem = found;
      if (found !== "locked" && typeof from === "string") {
        open = null;
        triedAt = performance.now();
        try {
          current.db.close();
        } catch {
          // It is damaged, and nobody uses it any more.
        }
      }
      return otherwise();
    }
  };

  const links: Omit<BackendLinks, "unlink"> = {
    exists: (appId) =>
      read(
        (r) => r.links.exists(appId),
        () => false,
      ),
    trace: (...args) =>
      read(
        (r) => r.links.trace(...args),
        () => ({ spans: [], omitted: 0 }),
      ),
    reached: (...args) =>
      read(
        (r) => r.links.reached(...args),
        () => new Map(),
      ),
    present: (...args) =>
      read(
        (r) => r.links.present(...args),
        () => new Set(),
      ),
  };
  const logLinks: Omit<BackendLogLinks, "unlink"> = {
    exists: (appId) =>
      read(
        (r) => r.logLinks.exists(appId),
        () => false,
      ),
    trace: (...args) =>
      read(
        (r) => r.logLinks.trace(...args),
        () => [],
      ),
  };
  const nothing = (maxMegabytes: number) => ({
    state: "ok" as const,
    share: 0,
    bytes: 0,
    serverBytes: 0,
    maxBytes: maxMegabytes * 1_000_000,
  });
  const spanSources: SpanSources = {
    storageOf: (appId) =>
      read(
        (r) => r.spanSources.storageOf(appId),
        () => nothing(backend.megabytes),
      ),
    sources: (appId) =>
      read(
        (r) => r.spanSources.sources(appId),
        () => [],
      ),
  };
  const logSources: LogSources = {
    storageOf: (appId) =>
      read(
        (r) => r.logSources.storageOf(appId),
        () => nothing(backendLogs.megabytes),
      ),
    sources: (appId) =>
      read(
        (r) => r.logSources.sources(appId),
        () => [],
      ),
  };
  return {
    read,
    links,
    logLinks,
    spanSources,
    logSources,
    /** How many times something could not be read. Whoever joins many answers can tell whether one is not complete. */
    misses: () => misses,
    /** Why the last try could not read it, or null. */
    problem: (): TelemetryProblem | null => (reader() ? null : (problem ?? "failed")),
  };
};
export type TelemetryReads = ReturnType<typeof createTelemetryReads>;
export type TelemetryLinks = TelemetryReads["links"];
export type TelemetryLogLinks = TelemetryReads["logLinks"];
