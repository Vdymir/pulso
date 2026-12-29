// Privacy, ingest limits, system status, security checks and the audit log
// (privacy.ts, ingest-limits.ts, system.ts, security.ts and audit.ts in apps/server/src).

import type { StorageStatus } from "./storage.ts";

export type RetentionKey = "analyticsDays" | "errorsDays" | "feedbackDays" | "screenshotDays" | "revenueDays";

/** What PUT /api/apps/:appId/privacy takes. Days are 7 to 3650, or null to keep data forever. */
export interface PrivacySettings {
  scrub: boolean;
  scrubKeys: string[];
  retention: Record<RetentionKey, number | null>;
}

/** What GET /api/apps/:appId/privacy returns. */
export interface PrivacyState extends PrivacySettings {
  /** When retention last ran for this app, or null if it never did. */
  lastSweepAt: number | null;
}

/** Rows a save deleted right away because a retention period got shorter. */
export type PrivacyDeleted = Record<
  "events" | "sessions" | "perf" | "users" | "surveyResponses" | "errors" | "issues" | "feedback" | "screenshots" | "revenue",
  number
>;

export interface PrivacySaved extends PrivacyState {
  deleted: PrivacyDeleted;
}

// ───────── Ingest limits (apps/server/src/ingest-limits.ts) ─────────

/** What GET /api/apps/:appId/limits returns. PUT takes only `eventsPerMinute`. */
export interface IngestLimit {
  /** null follows the server's default, 0 means no limit. */
  eventsPerMinute: number | null;
  serverDefault: number | null;
  /** The limit in force, or null without one. */
  effective: number | null;
  /** Events the app may send at once after being quiet. */
  burst: number | null;
  /** Requests refused so far. */
  throttled: number;
  lastThrottledAt: number | null;
}

// ───────── Security Center and audit log (apps/server/src/security.ts, audit.ts) ─────────

export type CheckLevel = "risk" | "warn" | "info" | "ok";

/** One Security Center check. The server reports facts; the dashboard writes the words. */
export interface SecurityCheck {
  /** Such as "https" or "tokens_no_expiry". A newer server may send ids this dashboard does not know. */
  id: string;
  level: CheckLevel;
  /** How many things the check found, when it counts something. */
  count?: number;
  /** Apps the check is about. */
  apps?: { id: string; name: string }[];
  /** Extra facts, never secrets. */
  data?: Record<string, string | number | boolean | null>;
}

/** What GET /api/security returns. Checks come sorted from risk to ok. */
export interface SecurityReport {
  checkedAt: number;
  checks: SecurityCheck[];
}

/** What GET /api/system returns. A size is null when the server cannot read it. */
export interface SystemReport {
  checkedAt: number;
  version: string;
  bunVersion: string;
  startedAt: number;
  database: {
    sizeBytes: number | null;
    walBytes: number | null;
    freeBytes: number | null;
    diskFreeBytes: number | null;
    diskTotalBytes: number | null;
  };
  apps: { id: string; name: string; events24h: number; events7d: number }[];
  checks: SecurityCheck[];
  /** Not there with an older server. */
  storage?: StorageStatus;
}

export interface AuditActor {
  kind: "owner" | "member" | "token";
  id: string | null;
  /** The member's email, the token's name or the owner. */
  name: string | null;
  /** "bearer" when the request came from the API instead of a dashboard session. */
  via: "session" | "bearer" | null;
}

export interface AuditEntry {
  id: string;
  at: number;
  appId: string | null;
  /** Null when nobody was signed in, such as a failed sign-in. */
  actor: AuditActor | null;
  /** Such as "flag.update". A newer server may record actions this dashboard does not know. */
  action: string;
  target: string | null;
  details: Record<string, unknown> | null;
  /** Client address, when the server knows it. */
  client: string | null;
}

/** What GET /api/audit returns, newest first. Pass `next` as `before` to get the following page. */
export interface AuditPage {
  entries: AuditEntry[];
  next: number | null;
}
