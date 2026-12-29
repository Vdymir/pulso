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
