import { tr } from "./locale.ts";

/** Sent on every request. The server refuses cookie-authenticated writes without it (CSRF guard). */
const CSRF_HEADERS = { "x-requested-with": "pulso" };
/** Where dashboards before cookie sessions kept the ADMIN_TOKEN. */
const LEGACY_TOKEN_KEY = "pulso:admin-token";

/** A failed API call. `status` is the HTTP status and `retryAfter` the seconds a 429 asks to wait. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}
export class UnauthorizedError extends ApiError {}

const listeners = new Set<() => void>();
/** Called when the API answers 401 (the session ended): the app goes back to the sign-in screen. */
export const onUnauthorized = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const messages: Record<string, string> = {
  "Name is required": tr("Name is required", "Se requiere un nombre"),
  "Invalid data": tr("Invalid data", "Datos no válidos"),
  "Invalid status": tr("Invalid status", "Estado no válido"),
  "Specify a flag and a conversion event": tr(
    "Specify a flag and a conversion event",
    "Indica el flag y el evento de conversión",
  ),
  "Choose between 2 and 10 funnel steps": tr("Choose between 2 and 10 funnel steps", "Elige entre 2 y 10 pasos del embudo"),
  "Invalid funnel definition": tr("Invalid funnel definition", "Definición del embudo no válida"),
  "Invalid path definition": tr("Invalid path definition", "Definición de rutas no válida"),
  "Invalid key (letters, numbers, _ . : -)": tr(
    "Invalid key (letters, numbers, _ . : -)",
    "Clave no válida (letras, números, _ . : -)",
  ),
  "Confirm the user ID": tr("Confirm the user ID", "Confirma el identificador del usuario"),
  "not found": tr("Not found", "No encontrado"),
  unauthorized: tr("Your session has ended. Sign in again.", "Tu sesión ha terminado. Vuelve a entrar."),
  forbidden: tr("You do not have permission to do that.", "No tienes permiso para hacer eso."),
  "Invalid credentials": tr("Invalid credentials", "Credenciales no válidas"),
  "Too many attempts. Try again later.": tr("Too many attempts. Try again later.", "Demasiados intentos. Inténtalo más tarde."),
  "Enter your email and password": tr("Enter your email and password", "Introduce tu email y tu contraseña"),
  "This invitation is invalid or has expired": tr(
    "This invitation is invalid or has expired",
    "Esta invitación no es válida o ha caducado",
  ),
  "Use at least 12 characters": tr("Use at least 12 characters", "Usa al menos 12 caracteres"),
  "Use at most 256 characters": tr("Use at most 256 characters", "Usa como máximo 256 caracteres"),
  "That email already has access": tr("That email already has access", "Ese email ya tiene acceso"),
  "You cannot change your own access": tr("You cannot change your own access", "No puedes cambiar tu propio acceso"),
  "Enter a name, a valid email and a role": tr(
    "Enter a name, a valid email and a role",
    "Introduce un nombre, un email válido y un rol",
  ),
  "Enter a name and at least one scope": tr("Enter a name and at least one scope", "Introduce un nombre y al menos un permiso"),
  "Unknown app": tr("One of the selected apps no longer exists", "Una de las apps elegidas ya no existe"),
  "Invalid privacy settings": tr("Invalid privacy settings", "Ajustes de privacidad no válidos"),
  "Invalid ingest limit": tr("Enter a whole number from 60 to 10,000,000", "Escribe un número entero entre 60 y 10.000.000"),
  "Invalid alert rule": tr("Check the alert rule fields", "Revisa los campos de la regla de alerta"),
  "Invalid digest": tr("Check the digest fields", "Revisa los campos del resumen"),
  "An app can have at most 10 digests": tr("An app can have at most 10 digests", "Una app puede tener como máximo 10 resúmenes"),
  "Unknown destination": tr(
    "That destination is not configured on this server",
    "Ese destino no está configurado en este servidor",
  ),
  "Invalid cohort": tr("Check the cohort conditions", "Revisa las condiciones de la cohorte"),
  "A cohort with that name already exists": tr("A cohort with that name already exists", "Ya existe una cohorte con ese nombre"),
  "An app can have at most 100 cohorts": tr(
    "An app can have at most 100 cohorts",
    "Una app puede tener como máximo 100 cohortes",
  ),
  "Invalid experiment": tr("Check the experiment fields", "Revisa los campos del experimento"),
  "An experiment with that name already exists": tr(
    "An experiment with that name already exists",
    "Ya existe un experimento con ese nombre",
  ),
  "An app can have at most 200 experiments": tr(
    "An app can have at most 200 experiments",
    "Una app puede tener como máximo 200 experimentos",
  ),
  "Too many test notifications. Try again later.": tr(
    "Too many test notifications. Try again in a few minutes.",
    "Demasiadas notificaciones de prueba. Inténtalo de nuevo en unos minutos.",
  ),
  "Invalid report": tr("Check the report fields", "Revisa los campos del informe"),
  "This report changed since you opened it": tr(
    "Someone saved this report after you opened it. Reload it to see their changes, then apply yours again.",
    "Alguien guardó este informe después de que lo abrieras. Recárgalo para ver sus cambios y vuelve a aplicar los tuyos.",
  ),
  "Only the owner can change who sees a report": tr(
    "Only the owner can change who sees a report",
    "Solo quien creó el informe puede cambiar quién lo ve",
  ),
  "This app has too many reports": tr(
    "This app has too many reports. Delete one before saving another.",
    "Esta app tiene demasiados informes. Borra uno antes de guardar otro.",
  ),
  "Invalid survey": tr("Check the survey fields", "Revisa los campos de la encuesta"),
  "Questions can only change while the survey is a draft": tr(
    "Questions can only change while the survey is a draft",
    "Las preguntas solo se pueden cambiar mientras la encuesta es un borrador",
  ),
  "The survey is already active": tr("The survey is already active", "La encuesta ya está activa"),
  "Only an active survey can be stopped": tr("Only an active survey can be stopped", "Solo se puede detener una encuesta activa"),
  "An app can have at most 100 surveys": tr(
    "An app can have at most 100 surveys",
    "Una app puede tener como máximo 100 encuestas",
  ),
};

/**
 * Calls the dashboard API with the session cookie. A 401 outside /api/auth/ ends the session in the UI;
 * /api/auth/ calls report it to their caller instead (wrong password, expired invite, signed out).
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: {
      ...CSRF_HEADERS,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 204) return null as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw failure(path, res, data);
  return data as T;
}

/** The error for a failed response, with the server message translated. A 401 also ends the session. */
const failure = (path: string, res: Response, data: { error?: string; message?: string } | null): ApiError => {
  const raw = data?.error ?? data?.message ?? `HTTP ${res.status}`;
  const message = Object.hasOwn(messages, raw) ? (messages[raw] as string) : raw;
  if (res.status === 401) {
    if (!path.startsWith("/api/auth/")) for (const l of listeners) l();
    return new UnauthorizedError(message, 401);
  }
  const retryAfter = Number(res.headers.get("retry-after"));
  return new ApiError(message, res.status, retryAfter > 0 ? retryAfter : undefined);
};

/** The file name a `content-disposition: attachment` header suggests, if any. */
export const attachmentName = (header: string | null): string | null => {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*(?:UTF-8'[^']*')?([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim().replace(/^"|"$/g, ""));
    } catch {
      // Malformed encoding: fall back to the plain parameter.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  return (plain?.[1] ?? plain?.[2])?.trim() || null;
};

/**
 * Downloads an authenticated file (such as a user data export) with the session cookie and saves it
 * under the name the server suggests, or `fallbackName`.
 */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  const res = await fetch(path, { credentials: "same-origin", headers: CSRF_HEADERS });
  if (!res.ok) throw failure(path, res, await res.json().catch(() => null));
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = attachmentName(res.headers.get("content-disposition")) ?? fallbackName;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give the browser a moment to start the download before the URL goes away.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Downloads an authenticated binary (screenshots) and returns a blob URL. */
export async function apiBlobUrl(path: string): Promise<string> {
  const res = await fetch(path, { credentials: "same-origin", headers: CSRF_HEADERS });
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
  return URL.createObjectURL(await res.blob());
}

let restoring: Promise<Principal | null> | undefined;
/**
 * Finds out who is signed in, or null. A token saved by dashboards older than cookie sessions is
 * removed and exchanged once for a session, so the upgrade does not sign the owner out.
 * Concurrent calls (React StrictMode runs effects twice) share one request.
 */
export const restoreSession = () =>
  (restoring ??= (async () => {
    const legacy = localStorage.getItem(LEGACY_TOKEN_KEY);
    if (legacy) {
      localStorage.removeItem(LEGACY_TOKEN_KEY);
      try {
        return await api<Principal>("/api/auth/login", { method: "POST", body: { token: legacy } });
      } catch {
        // The saved token no longer works: fall back to the current session, if any.
      }
    }
    try {
      return await api<Principal>("/api/auth/me");
    } catch (e) {
      if (e instanceof UnauthorizedError) return null;
      throw e;
    }
  })().finally(() => {
    restoring = undefined;
  }));

// ───────── Access (apps/server/src/access.ts) ─────────

export type Permission = "read" | "write" | "sourcemaps" | "manage" | "admin";
export type TokenScope = Exclude<Permission, "admin">;
export type Role = "admin" | "editor" | "viewer";

/** Who is signed in, as /api/auth/me returns it. */
export interface Principal {
  kind: "owner" | "member" | "token";
  id: string;
  name: string;
  email?: string;
  role: Role | "owner" | "token";
  permissions: Permission[];
  /** Apps this principal can open, or null for every app. */
  appIds: string[] | null;
}

export interface Member {
  id: string;
  email: string;
  name: string;
  role: Role;
  appIds: string[] | null;
  status: "active" | "invited";
  inviteExpiresAt: number | null;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  appIds: string[] | null;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
}

// ───────── Privacy (apps/server/src/privacy.ts) ─────────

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

// ───────── Saved reports (apps/server/src/reports.ts) ─────────

export type ReportMetric = "active_users" | "sessions" | "crash_free_sessions" | "events" | "errors" | "crashes";
export type ReportRange = { type: "relative"; days: number } | { type: "absolute"; from: string; to: string };
export interface ReportFilters {
  platforms: string[];
  appVersions: string[];
}
export type ReportWidget = { id: string; title?: string } & (
  | { type: "kpi" | "trend"; metric: ReportMetric; event?: string }
  | { type: "top_events"; kind: "track" | "screen"; limit: number }
  | {
      type: "breakdown";
      dimension: "platform" | "app_version";
      metric: "sessions" | "active_users" | "crash_free_sessions";
      limit: number;
    }
  | { type: "top_issues"; fatalOnly: boolean; limit: number }
);
export interface ReportDefinition {
  range: ReportRange;
  filters: ReportFilters;
  widgets: ReportWidget[];
}
/** What POST /api/apps/:appId/reports takes. PUT also takes the `revision` being edited. */
export interface ReportInput {
  name: string;
  description: string;
  visibility: "private" | "shared";
  definition: ReportDefinition;
}
export interface Report extends ReportInput {
  id: string;
  owner: { id: string; name: string | null };
  mine: boolean;
  canEdit: boolean;
  canDelete: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}
export type WidgetResult =
  | { id: string; type: "kpi"; value: number | null; previous: number | null }
  | { id: string; type: "trend"; points: { day: string; value: number | null }[] }
  | { id: string; type: "top_events"; rows: { name: string; count: number; users: number }[] }
  | { id: string; type: "breakdown"; rows: { value: string; metric: number | null }[] }
  | {
      id: string;
      type: "top_issues";
      rows: { id: string; type: string; message: string; count: number; fatal: number; users: number }[];
    }
  | { id: string; type: ReportWidget["type"]; skipped: true };
/** What running a report (GET …/reports/:id/data or POST …/reports/preview) returns. */
export interface ReportRun {
  range: { from: number; to: number; days: number };
  widgets: WidgetResult[];
  truncated: boolean;
}
export interface ReportSuggestions {
  platforms: string[];
  appVersions: string[];
  events: string[];
}

// ───────── Outbound alerts (apps/server/src/alerts.ts) ─────────

export type DestinationType = "webhook" | "slack" | "teams" | "discord" | "email";
/** A destination configured on the server. Its URL and secrets never reach the dashboard. */
export interface AlertDestination {
  id: string;
  name: string;
  type: DestinationType;
}

export type AlertKind = "new_issue" | "regression" | "crash_free" | "metric";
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
  kind: AlertKind | "crash_free_recovered" | "metric_recovered" | "test" | "digest";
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

// ───────── Scheduled digests (apps/server/src/digests.ts) ─────────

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

// ───────── Tipos (apps/server/src/app.ts + metrics.ts) ─────────

export interface AppInfo {
  id: string;
  name: string;
  publicKey: string;
  createdAt: number;
  revenueCat: {
    webhookUrl: string;
    /** Null unless the signed-in principal can manage apps. */
    authorizationHeader: string | null;
    signingSecretConfigured: boolean;
  };
}

export interface Portfolio {
  totals: { netRevenue: number | null; mrr: number | null; activeUsers: number | null; activeSubscriptions: number | null };
  apps: {
    id: string;
    name: string;
    activeUsers: number;
    mau: number;
    sessions: number;
    crashFreeSessions: number | null;
    netRevenue: number;
    mrr: number;
    activeSubscriptions: number;
    arpu: number | null;
    openIssues: number;
    newFeedback: number;
    /** `revenue` is sales and `refunds` is negative: see `netOf`. */
    daily: { day: string; users: number; revenue: number; refunds?: number }[];
  }[];
}

export interface Breakdown {
  value: string;
  sessions: number;
  users: number;
  crash_free: number | null;
}
export interface EventStat {
  name: string;
  count: number;
  users: number;
  last_seen: number;
}

export interface Overview {
  kpis: {
    activeUsers: number;
    dau: number;
    wau: number;
    mau: number;
    newUsers: number;
    sessions: number;
    avgSessionSec: number | null;
    crashFreeSessions: number | null;
    crashFreeUsers: number | null;
    errors: number;
    fatalErrors: number;
    openIssues: number;
    newFeedback: number;
    netRevenue: number | null;
    mrr: number | null;
    activeSubscriptions: number;
    arpu: number | null;
  };
  daily: {
    day: string;
    users: number;
    sessions: number;
    crashed: number;
    newUsers: number;
    errors: number;
    /** Sales. `refunds` is negative: see `netOf`. */
    revenue: number;
    refunds?: number;
  }[];
  topEvents: EventStat[];
  topScreens: EventStat[];
  platforms: Breakdown[];
  versions: Breakdown[];
  /** Missing on servers older than the coverage report. */
  coverage?: {
    sessions: number;
    sessionsWithUser: number;
    users: number;
    identifiedUsers: number;
    events: number;
    eventsWithUser: number;
    revenueEvents: number;
    linkedRevenueEvents: number;
  };
}

export interface EventDetail {
  name: string;
  daily: { day: string; count: number; users: number }[];
  props: string[];
  values: { value: string | number; count: number; users: number }[];
}

export interface FunnelStep {
  name: string;
  users: number;
  conversion: number | null;
  stepConversion: number | null;
  medianSecFromPrev: number | null;
}
export type FilterOp = "eq" | "neq" | "contains" | "gt" | "lt" | "exists" | "not_exists";
export interface PropertyFilter {
  property: string;
  op: FilterOp;
  value?: string;
}
export type FunnelMode = "closed" | "open";
export type FunnelBreakdownBy = "platform" | "app_version";
export interface FunnelBreakdown {
  by: FunnelBreakdownBy;
  segments: { value: string; users: number; steps: FunnelStep[] }[];
  omitted: number;
}
export interface PathNode {
  id: number;
  parent: number | null;
  depth: number;
  type: "event" | "end" | "other";
  name: string | null;
  sessions: number;
  share: number | null;
}
export interface PathResult {
  event: string;
  direction: "forward" | "backward";
  depth: number;
  sessions: number;
  sampled: boolean;
  nodes: PathNode[];
}
export interface Cohort {
  week: string;
  size: number;
  retention: (number | null)[];
}

export interface Issue {
  id: string;
  type: string;
  message: string;
  culprit: string | null;
  status: string;
  first_seen: number;
  last_seen: number;
  total: number;
  fatal_count: number;
  first_release: string | null;
  last_release: string | null;
  events: number;
  users: number;
  fatal: number;
}
export interface Symbolication {
  kind: "r8" | "dsym" | "elf";
  status: "symbolicated" | "partial" | "missing_debug_files" | "missing_build" | "toolchain_unavailable" | "failed";
  missing?: string[];
  release?: string | null;
  build?: string | null;
}

export interface DebugFiles {
  files: {
    id: string;
    kind: "r8" | "dsym" | "elf";
    name: string;
    release: string | null;
    build: string | null;
    uuid: string | null;
    arch: string | null;
    mapId: string | null;
    size: number;
    uploadedAt: number;
  }[];
  toolchain: { retrace: boolean; symbolizer: "llvm-symbolizer" | "atos" | null };
}

export interface IssueDetail {
  releases: { version: string | null; ota: string | null; firstSeen: number; lastSeen: number; events: number; users: number }[];
  issue: {
    id: string;
    type: string;
    message: string;
    culprit: string | null;
    status: string;
    first_seen: number;
    last_seen: number;
    count: number;
    fatal_count: number;
    first_release: string | null;
    last_release: string | null;
  };
  latest: null | {
    id: string;
    ts: number;
    rawStack?: string | null;
    /** How a native stack was resolved. Null for JavaScript stacks, which use source maps. */
    symbolication?: Symbolication | null;
    stack: string | null;
    fatal: number;
    handled: number;
    user_key: string | null;
    platform: string | null;
    app_version: string | null;
    session_id: string | null;
    tags: Record<string, string> | null;
    extra: Record<string, unknown> | null;
    device: Record<string, unknown> | null;
    breadcrumbs: { ts: number; category: string; message: string; data?: unknown }[] | null;
  };
  daily: { day: string; events: number; users: number }[];
  versions: { value: string; events: number }[];
  platforms: { value: string; events: number }[];
  users: number;
  /** Affected users with a production purchase at any time (historical buyers). */
  payingUsers: number;
  /** Affected users whose paid subscription covered the error. */
  activeSubscribers?: number;
  /** Share of this issue's events that carry a user ID and can be matched to purchases. */
  identifiedShare?: number | null;
}

export interface PayerAlert {
  id: string;
  type: string;
  /** Same as `buyers`; kept for older clients. */
  users: number;
  buyers?: number;
  activeSubscribers?: number;
  affectedUsers?: number;
  events?: number;
  identifiedEvents?: number;
  identifiedShare?: number | null;
}

export interface Performance {
  metrics: { name: string; unit: string; count: number; p50: number | null; p75: number | null; p95: number | null }[];
  http: {
    method: string;
    host: string;
    path: string;
    count: number;
    p50: number | null;
    p95: number | null;
    errorRate: number | null;
  }[];
  trends: Record<string, { day: string; p75: number | null }[]>;
  /** Startup percentiles by `app.start` type (cold, warm or unknown). Missing on servers before tracing. */
  startup?: ({ type: string } & Percentiles)[];
  /** `screen.load` percentiles by screen. Missing on servers before tracing. */
  screens?: ({ screen: string } & Percentiles)[];
}

export interface Percentiles {
  count: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
}

export interface TraceSummary {
  traceId: string;
  name: string;
  startedAt: number;
  durationMs: number;
  spans: number;
  errors: number;
  platform: string | null;
  appVersion: string | null;
}

export interface TraceSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  offsetMs: number;
  durationMs: number;
  status: "ok" | "error" | null;
  attrs: Record<string, string | number | boolean>;
  platform: string | null;
  appVersion: string | null;
  sessionId: string | null;
}

export interface TraceDetail {
  traceId: string;
  startedAt: number;
  durationMs: number;
  spans: TraceSpan[];
}

export interface Revenue {
  kpis: {
    grossRevenue: number | null;
    refunds: number | null;
    netRevenue: number | null;
    proceeds: number | null;
    mrr: number | null;
    arr: number | null;
    activeSubscriptions: number;
    activeTrials: number;
    billingIssues: number;
    cancelledButActive: number;
    atRiskMrr: number | null;
    newPaidSubscriptions: number;
    trialsStarted: number;
    trialConversions: number;
    churned: number;
    payingUsers: number;
    arpu: number | null;
    arppu: number | null;
    payerConversion: number | null;
    payersWithCrashes: number;
  };
  daily: { day: string; revenue: number | null; refunds: number | null }[];
  byProduct: { product: string; revenue: number | null; transactions: number }[];
  byStore: { key: string; revenue: number | null }[];
  byCountry: { key: string; revenue: number | null }[];
  byPlatform: { key: string; revenue: number | null }[];
  coverage?: { revenueEvents: number; linkedRevenueEvents: number };
  recent: {
    id: string;
    type: string;
    app_user_id: string | null;
    user_key: string | null;
    product_id: string | null;
    period_type: string | null;
    store: string | null;
    environment: string | null;
    price_usd: number | null;
    currency: string | null;
    price_local: number | null;
    country: string | null;
    cancel_reason: string | null;
    ts: number;
  }[];
}

/** One day mark of an LTV row: cumulative net revenue of the users who reached it. */
export interface LtvMark {
  day: number;
  users: number;
  complete: boolean;
  netRevenue: number | null;
  revenuePerUser: number | null;
  payingUsers: number;
}

export interface LtvRow {
  key: string;
  users: number;
  payingUsers: number;
  payingConversion: number | null;
  netRevenue: number | null;
  arpu: number | null;
  arppu: number | null;
  marks: LtvMark[];
}

/** What GET /api/apps/:appId/revenue/ltv returns. */
export interface Ltv {
  group: "week" | "month" | "platform";
  from: string;
  to: string;
  cohort: { id: string; name: string } | null;
  marks: number[];
  computedAt: number;
  revenueData: { connected: boolean; productionEvents: number; lastEventAt: number | null; excludedBeforeFirstSeen: number };
  total: LtvRow;
  groups: LtvRow[];
}

export interface FeedbackItem {
  id: string;
  kind: "bug" | "idea" | "other";
  message: string;
  email: string | null;
  has_screenshot: number;
  user_key: string | null;
  session_id: string | null;
  platform: string | null;
  app_version: string | null;
  metadata: Record<string, unknown> | null;
  status: string;
  created_at: number;
}

export type FlagValue = boolean | string | number;
export interface Condition {
  attr: string;
  op: string;
  value: string | number | string[];
}
export interface Flag {
  key: string;
  type: "boolean" | "string" | "number";
  defaultValue: FlagValue;
  enabled: boolean;
  description?: string;
  rules: { conditions: Condition[]; value: FlagValue }[];
  rollout: { percentage: number; value: FlagValue } | null;
}

export interface UserTimeline {
  userKey: string;
  traits: Record<string, unknown>;
  summary: {
    sessions: number;
    first_seen: number | null;
    last_seen: number | null;
    crashes: number | null;
    platforms: string | null;
    versions: string | null;
    ltv: number | null;
  };
  subscriptions: {
    key: string;
    productId: string | null;
    store: string | null;
    status: string;
    periodType: string | null;
    expiresAt: number | null;
    willRenew: boolean;
    billingIssue: boolean;
    lastPrice: number | null;
    periodDays: number | null;
  }[];
  timeline: { ts: number; kind: string; title: string; detail: string | null; session_id: string | null }[];
}

// ───────── Saved cohorts (apps/server/src/cohorts.ts) ─────────

export type CohortCondition =
  | {
      type: "trait";
      key: string;
      op: "eq" | "neq" | "contains" | "gt" | "lt" | "exists" | "not_exists";
      value?: string | number;
    }
  | { type: "platform" | "app_version"; op: "eq" | "neq"; value: string }
  | { type: "first_seen"; op: "within" | "before"; days: number }
  | {
      type: "event";
      op: "did" | "did_not";
      kind: "track" | "screen";
      name: string;
      count: number;
      days: number;
      where?: { key: string; value: string };
    }
  | { type: "revenue"; op: "paid" | "not_paid"; days: number };

export interface CohortDefinition {
  match: "all" | "any";
  activeDays: number;
  conditions: CohortCondition[];
}

/** What POST and PUT /api/apps/:appId/cohorts take. */
export interface CohortInput {
  name: string;
  description: string;
  definition: CohortDefinition;
}

export interface Cohort extends CohortInput {
  id: string;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What GET /api/apps/:appId/cohorts/:id/members and POST /api/apps/:appId/cohorts/preview return. */
export interface CohortMembership {
  size: number;
  population: number;
  members: { userKey: string; firstSeen: number; lastSeen: number; sessions: number }[];
  nextCursor: string | null;
  computedAt: number;
}

// ───────── Saved experiments (apps/server/src/experiments.ts) ─────────

export type ExperimentStatus = "draft" | "running" | "stopped";
export type Guardrail = { type: "crashes" } | { type: "errors" } | { type: "latency"; name: string } | { type: "refunds" };

/** What POST and PUT /api/apps/:appId/experiments/saved take. */
export interface ExperimentInput {
  key: string;
  name: string;
  hypothesis: string;
  /** Left out, the server takes it from the flag rollout, or uses "control" or the first variant. */
  control?: string;
  /** Left out, the server takes them from the flag rollout. */
  variants?: { name: string; weight: number }[];
  goal: string;
  windowHours: number | null;
  /** Planned run, epoch milliseconds. */
  start: number | null;
  end: number | null;
  status: ExperimentStatus;
  /** Left out, the server shows crashes, errors, app.start latency and refunds. */
  guardrails?: Guardrail[];
}

export interface SavedExperiment extends Required<ExperimentInput> {
  id: string;
  startedAt: number | null;
  stoppedAt: number | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExperimentComparison {
  control: string;
  difference: number;
  low: number;
  high: number;
  relativeLift: number | null;
  significant: boolean;
  lowSample: boolean;
  arpuDifference: number;
  arpuLow: number;
  arpuHigh: number;
}

/** One variant, as GET /api/apps/:appId/experiments and the saved results return it. */
export interface ExperimentArm {
  variant: string;
  users: number;
  converted: number;
  rate: number;
  low: number;
  high: number;
  revenue: number;
  arpu: number;
  crossovers?: number;
  isControl?: boolean;
  vsControl?: ExperimentComparison | null;
}

export type VerdictState = "collecting" | "srm" | "inconclusive" | "better" | "worse";
export type VerdictReason =
  | "not_started"
  | "few_users"
  | "too_short"
  | "before_planned_end"
  | "srm"
  | "srm_unchecked"
  | "unexpected_variants"
  | "stopped_early"
  | "guardrail";

/** One variant of a guardrail: `count` of `n` users (payers for refunds) with a 95% Wilson interval. */
export interface GuardrailVariant {
  variant: string;
  isControl: boolean;
  n: number;
  count: number;
  rate: number | null;
  low: number | null;
  high: number | null;
  /** Difference with the control and its 95% Newcombe interval. */
  vsControl: { difference: number; low: number; high: number; lowSample: boolean } | null;
  /** The interval of the difference is entirely above zero. */
  worse: boolean;
  /** Crashes: sessions overlapping the users' windows and how many crashed. */
  sessions?: number;
  crashedSessions?: number;
  sessionRate?: number | null;
  /** Latency: measurements, their p75 in ms and its difference with the control's. */
  measurements?: number;
  p75?: number | null;
  p75Difference?: number | null;
}

export interface GuardrailResult {
  type: Guardrail["type"];
  /** Latency: the perf measurement name. */
  name?: string;
  unit: "users" | "payers";
  /** Latency: the control's p75, above which a user's median counts as slow. */
  threshold?: number | null;
  variants: GuardrailVariant[];
  /** Variants significantly worse than the control. */
  worse: string[];
}

/** What GET /api/apps/:appId/experiments/saved/:id/results returns. */
export interface ExperimentResults {
  experiment: SavedExperiment;
  run: {
    start: number | null;
    end: number | null;
    elapsedDays: number;
    minDays: number;
    minUsersPerArm: number;
    computedAt: number;
  };
  arms: ExperimentArm[];
  srm: {
    checked: boolean;
    threshold: number;
    users: number;
    chiSquare: number | null;
    degreesOfFreedom: number;
    pValue: number | null;
    mismatch: boolean;
    variants: { variant: string; users: number; expectedUsers: number; expectedShare: number; observedShare: number }[];
    unexpected: { variant: string; users: number }[];
  };
  guardrails: GuardrailResult[];
  verdict: {
    state: VerdictState;
    reasons: VerdictReason[];
    winner: string | null;
    variants: Record<string, "better" | "worse" | "inconclusive">;
  };
}

// ───────── Surveys (apps/server/src/surveys.ts) ─────────

export type SurveyStatus = "draft" | "active" | "stopped";
export type SurveyQuestionType = "rating" | "nps" | "single" | "multiple" | "text";
export type SurveyQuestion = { id: string; prompt: string; required: boolean } & (
  | { type: "rating" | "nps"; lowLabel?: string; highLabel?: string }
  | { type: "single" | "multiple"; choices: string[] }
  | { type: "text" }
);
export interface SurveyTargeting {
  event: string | null;
  platforms: string[] | null;
  minAppVersion: string | null;
  sample: number;
}
/** What POST and PUT /api/apps/:appId/surveys take. */
export interface SurveyInput {
  name: string;
  questions: SurveyQuestion[];
  targeting: SurveyTargeting;
}
export interface Survey extends SurveyInput {
  id: string;
  status: SurveyStatus;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  stoppedAt: number | null;
}
export type SurveyCounts = Record<"shown" | "dismissed" | "completed", number>;
/** One entry of GET /api/apps/:appId/surveys. */
export interface SurveySummary extends Survey {
  counts: SurveyCounts;
}
/** GET /api/apps/:appId/surveys/:id/answers/:questionId, and the first page inside the results. */
export interface SurveyTextPage {
  items: { id: string; text: string; ts: number; platform: string | null; appVersion: string | null }[];
  nextCursor: string | null;
}
export type SurveyQuestionResult = { id: string; prompt: string; answered: number } & (
  | { type: "rating"; distribution: { value: number; count: number }[]; average: number | null }
  | {
      type: "nps";
      distribution: { value: number; count: number }[];
      promoters: number;
      passives: number;
      detractors: number;
      score: number | null;
    }
  | { type: "single" | "multiple"; choices: { choice: string; count: number }[] }
  | { type: "text"; answers: SurveyTextPage }
);
/** What GET /api/apps/:appId/surveys/:id/results returns. */
export interface SurveyResults extends SurveyCounts {
  survey: Survey;
  completionRate: number | null;
  questions: SurveyQuestionResult[];
  computedAt: number;
}
