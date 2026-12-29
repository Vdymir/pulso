// What came of the logs of the backends, what did not, and how much there is. The counts are in the main database, and the logs in
// the file of the telemetry.
import type { BackendCredentials } from "./backend-credentials.ts";
import { createIntake, createStorage } from "./backend-intake.ts";
import type { BackendLimits, LogConfig } from "./backend-limits.ts";
import { LOG_LIMITS } from "./backend-log-levels.ts";
import type { BackendLogTelemetry, LogRejection } from "./backend-log-schemas.ts";
import type { DB } from "./db.ts";
import { OTLP_LOG_LIMITS } from "./otlp-logs.ts";

type SourceRow = {
  environment: string;
  service: string;
  logs: number;
  messages: number;
  first_seen: number;
  last_seen: number;
};
/** What the file of the telemetry says of the logs of an app. */
export const createLogSources = (db: DB, options: Omit<Parameters<typeof createStorage>[1], "table" | "signal">) => {
  const all = db.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM backend_log_groups g WHERE g.source_id = s.id) messages
     FROM backend_log_sources s WHERE s.app_id = ? ORDER BY s.environment, s.service`,
  );
  return {
    storageOf: createStorage(db, { ...options, table: "backend_log_sources", signal: "logs" }),
    sources: (appId: string) => all.all(appId) as SourceRow[],
  };
};
export type LogSources = ReturnType<typeof createLogSources>;

export const createBackendLogs = (
  db: DB,
  {
    config,
    credentials,
    limits,
    stored,
    now,
  }: {
    config: LogConfig;
    credentials: BackendCredentials;
    limits: BackendLimits;
    stored: LogSources;
    now: () => number;
  },
) => {
  const intake = createIntake<LogRejection>(db, { table: "backend_log_intake", filters: true, now });

  const status = (appId: string): BackendLogTelemetry => {
    const { week, lastAcceptedAt, lastProblemAt } = intake.read(appId);
    const { state, share, bytes, serverBytes, maxBytes } = stored.storageOf(appId);
    return {
      enabled: config.enabled,
      credentials: credentials.list(appId).filter((c) => c.signals.includes("logs")).length,
      retentionDays: config.days,
      limits: {
        logsPerMinute: limits.rates,
        logsPerRequest: OTLP_LOG_LIMITS.logs,
        services: LOG_LIMITS.sourcesPerApp,
        messagesPerService: LOG_LIMITS.groupsPerSource,
      },
      storage: {
        state: state === "nearly_full" && share >= LOG_LIMITS.errorsOnlyFrom ? "errors_only" : state,
        bytes,
        serverBytes,
        maxBytes,
      },
      lastAcceptedAt,
      lastProblemAt,
      week,
      sources: stored.sources(appId).map((s) => ({
        environment: s.environment,
        service: s.service,
        logs: s.logs,
        messages: s.messages,
        firstSeenAt: s.first_seen,
        lastSeenAt: s.last_seen,
      })),
    };
  };

  return { note: intake.note, refuse: intake.refuse, prune: intake.prune, status };
};
export type BackendLogs = ReturnType<typeof createBackendLogs>;
