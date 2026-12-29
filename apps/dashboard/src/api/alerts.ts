// Outbound alerts and scheduled digests (alerts.ts and digests.ts in apps/server/src).

export type DestinationType = "webhook" | "slack" | "teams" | "discord" | "email" | "telegram" | "whatsapp" | "github" | "jira";
/** A destination configured on the server. Its URL and secrets never reach the dashboard. */
export interface AlertDestination {
  id: string;
  name: string;
  type: DestinationType;
}

export type AlertKind = "new_issue" | "regression" | "crash_free" | "metric" | "release" | "service";
/** The calmest release recommendation that a rule notifies about. */
export type AlertAction = "investigate" | "pause" | "consider_rollback";
export type AlertMetric = "events" | "sessions" | "active_users" | "errors" | "revenue";
export type AlertCondition = "above" | "below" | "drops" | "rises";

/** What POST and PUT /api/apps/:appId/alerts take. */
export type AlertRuleInput =
  | { kind: "new_issue" | "regression"; name: string; destinations: string[]; enabled: boolean; fatalOnly: boolean }
  | {
      kind: "crash_free";
      name: string;
      destinations: string[];
      enabled: boolean;
      threshold: number;
      windowHours: number;
      minSessions: number;
    }
  | {
      kind: "metric";
      name: string;
      destinations: string[];
      enabled: boolean;
      metric: AlertMetric;
      eventName?: string;
      condition: AlertCondition;
      threshold: number;
      windowHours: number;
      minBaseline?: number;
    }
  | { kind: "release"; name: string; destinations: string[]; enabled: boolean; minAction: AlertAction }
  | {
      kind: "service";
      name: string;
      destinations: string[];
      enabled: boolean;
      /** Null for every environment. */
      environment: string | null;
      reminders: boolean;
      certificates: boolean;
    };

export type AlertRule = AlertRuleInput & {
  id: string;
  state: "ok" | "firing";
  lastValue: number | null;
  lastEvaluatedAt: number | null;
  lastFiredAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export interface AlertDelivery {
  id: string;
  ruleId: string | null;
  destination: string;
  kind:
    | Exclude<AlertKind, "service">
    | "crash_free_recovered"
    | "metric_recovered"
    | "service_down"
    | "service_reminder"
    | "service_recovered"
    | "service_ended"
    | "certificate"
    | "test"
    | "digest";
  status: "pending" | "sent" | "failed" | "suppressed";
  attempts: number;
  nextAttemptAt: number | null;
  lastError: string | null;
  createdAt: number;
  sentAt: number | null;
  /** In the language the request asked for with `locale`. */
  summary: string | null;
}

/** What GET /api/apps/:appId/alerts returns. */
export interface AlertsState {
  destinations: AlertDestination[];
  rules: AlertRule[];
  deliveries: AlertDelivery[];
  /** Absent on servers older than digests. */
  digests?: Digest[];
}

export type DigestFrequency = "daily" | "weekly";

/** What POST and PUT /api/apps/:appId/digests take. `weekday` (1 is Monday) only for weekly ones. */
export interface DigestInput {
  name: string;
  destinations: string[];
  enabled: boolean;
  frequency: DigestFrequency;
  weekday?: number;
  hour: number;
  timeZone: string;
}

export type Digest = DigestInput & {
  id: string;
  /** Null while paused. */
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
};
