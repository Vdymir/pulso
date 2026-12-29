// Security Center: checks on how this Pulso server is configured and used.
//
// The server reports facts and a level per check; the dashboard owns the wording in each language.
import type { Audit } from "./audit.ts";
import type { BackupState, BackupStatus } from "./backup.ts";
import type { DB } from "./db.ts";
import { DAY } from "./util.ts";

export type Level = "ok" | "info" | "warn" | "risk";

export interface Check {
  id: string;
  level: Level;
  /** How many things the check found, when it counts something. */
  count?: number;
  /** Apps the check is about. */
  apps?: { id: string; name: string }[];
  /** Extra facts the dashboard can show, never secrets. */
  data?: Record<string, string | number | boolean | null>;
}

export interface SecurityContext {
  db: DB;
  audit: Audit;
  publicUrl: string;
  adminToken: string;
  adminTokenSource: "env" | "file" | "temporary" | undefined;
  backupStatus: (() => BackupStatus) | undefined;
  limitOf: (appId: string) => { effective: number | null; lastThrottledAt: number | null };
  now: () => number;
  /** What storage.ts says of the disk and of the telemetry. */
  storage?: Check[];
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/;
/** Off is only a note, because another tool may back the volume up. */
const BACKUP_LEVEL: Record<BackupState, Level> = {
  off: "info",
  pending: "info",
  ok: "ok",
  stale: "warn",
  failed: "warn",
  incomplete: "warn",
};
const ORDER: Record<Level, number> = { risk: 0, warn: 1, info: 2, ok: 3 };

export const securityChecks = ({
  db,
  audit,
  publicUrl,
  adminToken,
  adminTokenSource,
  backupStatus,
  limitOf,
  now,
  storage = [],
}: SecurityContext): Check[] => {
  const at = now();
  const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];
  const num = (sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
  const checks: Check[] = [];

  // Transport: session cookies are only Secure, and credentials only private, over HTTPS.
  const https = publicUrl.startsWith("https:");
  checks.push({ id: "https", level: https ? "ok" : LOCAL.test(publicUrl) ? "info" : "risk", data: { publicUrl } });

  // ADMIN_TOKEN: a temporary or short token is easy to lose or guess.
  checks.push({
    id: "admin_token",
    level: adminTokenSource === "temporary" ? "risk" : adminToken.length < 32 ? "warn" : "ok",
    data: { source: adminTokenSource ?? null, length: adminToken.length, file: adminTokenSource === "file" },
  });

  // Owner bearer use: tools should hold scoped tokens instead of ADMIN_TOKEN.
  const ownerBearer = db.prepare("SELECT value FROM server_state WHERE key = 'owner_bearer_at'").get() as
    { value: string } | undefined;
  const lastOwnerBearer = ownerBearer ? Number(ownerBearer.value) : null;
  checks.push({
    id: "owner_bearer",
    level: lastOwnerBearer !== null && at - lastOwnerBearer < 30 * DAY ? "warn" : "ok",
    data: { lastUsedAt: lastOwnerBearer },
  });

  // Team accounts: without members everyone shares ADMIN_TOKEN.
  const members = num("SELECT COUNT(*) n FROM members WHERE password_hash IS NOT NULL");
  checks.push({ id: "team_accounts", level: members === 0 ? "warn" : "ok", count: members });

  const inactive = num(
    "SELECT COUNT(*) n FROM members WHERE password_hash IS NOT NULL AND COALESCE(last_login_at, created_at) < ?",
    at - 90 * DAY,
  );
  checks.push({ id: "inactive_members", level: inactive ? "warn" : "ok", count: inactive });

  const expiredInvites = num(
    "SELECT COUNT(*) n FROM members WHERE password_hash IS NULL AND invite_hash IS NOT NULL AND invite_expires_at <= ?",
    at,
  );
  checks.push({ id: "expired_invites", level: expiredInvites ? "info" : "ok", count: expiredInvites });

  const admins = num("SELECT COUNT(*) n FROM members WHERE role = 'admin' AND password_hash IS NOT NULL");
  checks.push({ id: "admins", level: admins > 3 ? "info" : "ok", count: admins });

  // API tokens.
  const live = "revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)";
  const noExpiry = num(`SELECT COUNT(*) n FROM api_tokens WHERE revoked_at IS NULL AND expires_at IS NULL`);
  checks.push({ id: "tokens_no_expiry", level: noExpiry ? "warn" : "ok", count: noExpiry });
  const unused = num(
    `SELECT COUNT(*) n FROM api_tokens WHERE ${live} AND created_at < ? AND COALESCE(last_used_at, 0) < ?`,
    at,
    at - 30 * DAY,
    at - 90 * DAY,
  );
  checks.push({ id: "tokens_unused", level: unused ? "warn" : "ok", count: unused });
  const broad = num(
    `SELECT COUNT(*) n FROM api_tokens WHERE ${live} AND app_ids IS NULL
       AND EXISTS (SELECT 1 FROM json_each(scopes) WHERE value IN ('write', 'manage'))`,
    at,
  );
  checks.push({ id: "tokens_broad", level: broad ? "info" : "ok", count: broad });

  // Apps.
  const unsigned = all<{ id: string; name: string }>(
    `SELECT id, name FROM apps WHERE rc_signing_secret IS NULL
       AND EXISTS (SELECT 1 FROM revenue_events r WHERE r.app_id = apps.id) ORDER BY created_at`,
  );
  checks.push({ id: "revenuecat_signature", level: unsigned.length ? "warn" : "ok", count: unsigned.length, apps: unsigned });
  const unscrubbed = all<{ id: string; name: string }>(
    "SELECT a.id, a.name FROM apps a JOIN app_privacy p ON p.app_id = a.id WHERE p.scrub = 0 ORDER BY a.created_at",
  );
  checks.push({ id: "scrubbing_off", level: unscrubbed.length ? "warn" : "ok", count: unscrubbed.length, apps: unscrubbed });
  const keepForever = all<{ id: string; name: string }>(
    `SELECT a.id, a.name FROM apps a LEFT JOIN app_privacy p ON p.app_id = a.id
     WHERE p.app_id IS NULL OR (p.analytics_days IS NULL AND p.errors_days IS NULL AND p.feedback_days IS NULL
       AND p.screenshot_days IS NULL AND p.revenue_days IS NULL) ORDER BY a.created_at`,
  );
  checks.push({ id: "retention_unset", level: keepForever.length ? "info" : "ok", count: keepForever.length, apps: keepForever });

  // Ingest limits: anyone can copy the public key of an app and send events with it.
  const limited = all<{ id: string; name: string }>("SELECT id, name FROM apps ORDER BY created_at").map((a) => ({
    a,
    ...limitOf(a.id),
  }));
  const unlimited = limited.filter((l) => l.effective === null).map((l) => l.a);
  checks.push({ id: "ingest_unlimited", level: unlimited.length ? "info" : "ok", count: unlimited.length, apps: unlimited });
  const throttled = limited.filter((l) => l.lastThrottledAt !== null && at - l.lastThrottledAt < DAY).map((l) => l.a);
  checks.push({ id: "ingest_throttled", level: throttled.length ? "warn" : "ok", count: throttled.length, apps: throttled });

  // Backups: failing silently is worse than having none, because nobody looks until the data is gone.
  const backup = backupStatus?.() ?? { state: "off" as const, last: null, error: null };
  checks.push({
    id: "backups",
    level: BACKUP_LEVEL[backup.state],
    data: { state: backup.state, lastAt: backup.last?.at ?? null, error: backup.error?.message ?? null },
  });

  checks.push(...storage);

  // Activity.
  const failed = audit.count("auth.login_failed", at - DAY);
  checks.push({ id: "failed_logins", level: failed >= 20 ? "risk" : failed >= 5 ? "warn" : "ok", count: failed });
  const denied = audit.count("access.denied", at - 7 * DAY);
  checks.push({ id: "access_denied", level: denied ? "info" : "ok", count: denied });

  return checks.sort((a, b) => ORDER[a.level] - ORDER[b.level]);
};
