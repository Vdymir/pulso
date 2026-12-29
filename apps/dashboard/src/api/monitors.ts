/** Services and their monitors (protocol/monitors.md). A newer server may add values to any of these lists. */
export type MonitorStateName = "up" | "down" | "unknown" | "paused";

export interface CheckResult {
  at: number;
  outcome: "ok" | "failed" | "inconclusive";
  reason: string | null;
  status: number | null;
  durationMs: number | null;
}
export interface MonitorSettings {
  name: string;
  url: string;
  method: "GET" | "HEAD";
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatus: string[];
  expectedText: string | null;
  maxRedirects: number;
  failAfter: number;
  recoverAfter: number;
  paused: boolean;
}
export interface Monitor extends MonitorSettings {
  id: string;
  state: MonitorStateName;
  unknownReason: string | null;
  since: number | null;
  successes: number;
  failures: number;
  checkedAt: number | null;
  nextCheckAt: number | null;
  lastResult: CheckResult | null;
  /** Missing from servers before protocol 1.18.0. */
  certificate?: MonitorCertificate | null;
  /** The one that is open, and until when nobody is notified. Missing from servers before protocol 1.19.0. */
  incident?: { id: string; startedAt: number; acknowledged: boolean } | null;
  maintenanceUntil?: number | null;
}
export interface Service {
  id: string;
  name: string;
  environment: string;
  monitors: Monitor[];
}

/** What GET /api/apps/:appId/services returns. */
export interface ServicesState {
  monitoring: {
    enabled: boolean;
    limits: { services: number; monitors: number; minIntervalSeconds: number; maxTimeoutMs: number };
  };
  services: Service[];
}
/** What GET /api/apps/:appId/monitors/:id returns. */
export interface MonitorStatus {
  service: Omit<Service, "monitors">;
  monitor: Monitor;
  results: CheckResult[];
}

export interface MonitorCertificate {
  valid: boolean;
  problem: string | null;
  validFrom: number | null;
  validTo: number | null;
  daysLeft: number | null;
  redirects: number;
  checkedAt: number;
  since: number;
}

/** What an hour, a day or a whole period adds up to. */
export interface MonitorMeasures {
  upMs: number;
  downMs: number;
  inconclusiveMs: number;
  pausedMs: number;
  unobservedMs: number;
  checks: { ok: number; failed: number; inconclusive: number };
  reasons: Record<string, number>;
  p50: number | null;
  p95: number | null;
}
export type MonitorBucket = MonitorMeasures & { start: number };
export interface MonitorChange {
  id: number;
  at: number;
  kind: string;
  from?: string;
  to?: string;
  target?: number;
  fields?: string[];
  fromSeconds?: number;
  toSeconds?: number;
}
/** What GET /api/apps/:appId/monitors/:id/history returns. */
export interface MonitorHistory {
  days: number;
  keptDays: number;
  from: number;
  to: number;
  bucketHours: 1 | 24;
  target: number;
  targets: { target: number; from: number; to: number }[];
  totals: MonitorMeasures & {
    availability: number | null;
    availabilityMissing: string | null;
    coverage: number | null;
  };
  buckets: MonitorBucket[];
  changes: MonitorChange[];
  omittedChanges: number;
}
