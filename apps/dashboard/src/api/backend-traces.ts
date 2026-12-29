// What backends send with OTLP (apps/server/src/backend-trace-schemas.ts).

export type BackendKind = "internal" | "server" | "client" | "producer" | "consumer";

export interface BackendCredential {
  id: string;
  name: string;
  environment: string;
  /** Null for any service of the environment. */
  service: string | null;
  signals: string[];
  prefix: string;
  createdAt: number;
  createdBy: string | null;
  rotatedAt: number | null;
  lastUsedAt: number | null;
  /** The secret before the last replacement, while it works. */
  previous: { until: number; lastUsedAt: number | null } | null;
}
/** What creating a credential or replacing its secret returns. */
export interface BackendSecret {
  credential: BackendCredential;
  secret: string;
}

export interface BackendSource {
  environment: string;
  service: string;
  serviceId: string | null;
  spans: number;
  operations: number;
  firstSeenAt: number;
  lastSeenAt: number;
}
export interface BackendTelemetry {
  enabled: boolean;
  credentials: number;
  retentionDays: number;
  limits: {
    spansPerMinute: { server: number; app: number; credential: number };
    spansPerRequest: number;
    bodyBytes: number;
    decompressedBytes: number;
    services: number;
    operationsPerService: number;
  };
  storage: { state: "ok" | "nearly_full" | "full"; bytes: number; serverBytes: number; maxBytes: number };
  lastAcceptedAt: number | null;
  lastProblemAt: number | null;
  week: {
    requests: number;
    accepted: number;
    repeated: number;
    /** Spans and requests, by reason. A newer server may send ones this dashboard does not know. */
    rejected: Record<string, number>;
    refused: Record<string, number>;
  };
  sources: BackendSource[];
}

interface Period {
  from: number;
  to: number;
  /** When there were too many spans to read, only those from here on count. */
  onlyFrom: number | null;
}
export interface BackendTraceSummary {
  traceId: string;
  spanId: string;
  service: string;
  environment: string;
  operation: string;
  kind: BackendKind;
  startedAt: number;
  durationMs: number;
  error: boolean;
  spans: number;
  errors: number;
  services: string[];
}
export interface BackendTraceList extends Period {
  traces: BackendTraceSummary[];
}
export interface BackendOperation {
  service: string;
  environment: string;
  operation: string;
  kind: BackendKind;
  received: number;
  errors: number;
  estimated: number | null;
  sampling: "none" | "sampled" | "unknown";
  p50: number;
  p95: number;
  p99: number;
}
export interface BackendOperations extends Period {
  omittedOperations: number;
  operations: BackendOperation[];
}
export interface BackendSpan {
  spanId: string;
  parentSpanId: string | null;
  service: string;
  environment: string;
  version: string | null;
  name: string;
  kind: BackendKind;
  offsetMs: number;
  durationMs: number;
  status: "error" | null;
  attrs: Record<string, string | number>;
}
export interface BackendTrace {
  traceId: string;
  startedAt: number;
  durationMs: number;
  omittedSpans: number;
  missingParents: number;
  spans: BackendSpan[];
}
