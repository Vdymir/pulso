// The logs that backends send with OTLP (apps/server/src/backend-log-schemas.ts).

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
/** What stays of the text of a log: nothing, what similar ones share, or all of it after cleaning. */
export type LogText = "none" | "template" | "message";
export interface LogSettings {
  minLevel: LogLevel;
  text: LogText;
}

export interface BackendLogTelemetry {
  enabled: boolean;
  credentials: number;
  retentionDays: number;
  limits: {
    logsPerMinute: { server: number; app: number; credential: number };
    logsPerRequest: number;
    services: number;
    messagesPerService: number;
  };
  storage: { state: "ok" | "nearly_full" | "errors_only" | "full"; bytes: number; serverBytes: number; maxBytes: number };
  lastAcceptedAt: number | null;
  lastProblemAt: number | null;
  week: {
    requests: number;
    accepted: number;
    repeated: number;
    /** Logs and requests, by reason. A newer server may send ones this dashboard does not know. */
    rejected: Record<string, number>;
    refused: Record<string, number>;
    /** Logs under the level of their credential, by their own. */
    filtered: Record<string, number>;
  };
  sources: {
    environment: string;
    service: string;
    logs: number;
    messages: number;
    firstSeenAt: number;
    lastSeenAt: number;
  }[];
}

interface Said {
  service: string;
  environment: string;
  level: LogLevel;
  logger: string | null;
  event: string | null;
  errorType: string | null;
  message: string | null;
  group: string;
}
export interface BackendLog extends Said {
  id: string;
  at: number;
  timeSource: "log" | "observed" | "received";
  severity: number;
  messageKind: "template" | "message" | null;
  version: string | null;
  traceId: string | null;
  spanId: string | null;
}
export interface BackendLogList {
  from: number;
  to: number;
  /** When there was more to read than one answer may, only the logs from here on were looked at. */
  searchedFrom: number | null;
  /** What gives the older ones, as `cursor`. */
  next: string | null;
  logs: BackendLog[];
}
export interface BackendLogGroup extends Said {
  logs: number;
  firstAt: number;
  lastAt: number;
}
export interface BackendLogGroups {
  from: number;
  to: number;
  onlyFrom: number | null;
  omittedGroups: number;
  groups: BackendLogGroup[];
}
