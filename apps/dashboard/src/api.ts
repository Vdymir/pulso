import { tr } from "./locale.ts";
import type { Principal } from "./api/access.ts";
import { changesData, forgetReports } from "./report-cache.ts";

export type * from "./api/access.ts";
export type * from "./api/admin.ts";
export type * from "./api/alerts.ts";
export type * from "./api/backend-logs.ts";
export type * from "./api/backend-traces.ts";
export type * from "./api/distributed-traces.ts";
export type * from "./api/cohorts.ts";
export type * from "./api/errors.ts";
export type * from "./api/experiments.ts";
export type * from "./api/issue-fix.ts";
export type * from "./api/issue-verification.ts";
export type * from "./api/metrics.ts";
export type * from "./api/monitors.ts";
export type * from "./api/ota.ts";
export type * from "./api/ota-policy.ts";
export type * from "./api/probes.ts";
export type * from "./api/release-comparison.ts";
export type * from "./api/release-recommendation.ts";
export type * from "./api/reports.ts";
export type * from "./api/incident-impact.ts";
export type * from "./api/service-incidents.ts";
export type * from "./api/storage.ts";
export type * from "./api/surveys.ts";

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
  "The telemetry of the backends is not available": tr(
    "The traces and logs of the backends cannot be read now. An admin can see why in Security, System.",
    "Ahora no se pueden leer las trazas ni los registros de los backends. Un administrador puede ver el motivo en Seguridad, Sistema.",
  ),
  "Nothing was erased: the telemetry is not available": tr(
    "Nothing was erased: the file with the traces and logs of the backends cannot be used now. See Security, System, and try again.",
    "No se borró nada: ahora no se puede usar el archivo con las trazas y los registros de los backends. Mira Seguridad, Sistema, y vuelve a intentarlo.",
  ),
  "Name is required": tr("Name is required", "Se requiere un nombre"),
  "Choose at least one module": tr("Choose at least one module", "Elige al menos un módulo"),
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
  "Invalid release comparison": tr(
    "Check the two releases, their dates and the events",
    "Revisa las dos versiones, sus fechas y los eventos",
  ),
  "Invalid release recommendation": tr(
    "Check the two releases and the day the candidate started",
    "Revisa las dos versiones y el día en que empezó la candidata",
  ),
  "Invalid recommendation settings": tr("Check the thresholds", "Revisa los umbrales"),
  "Invalid external incident": tr("Check the incident fields", "Revisa los campos de la incidencia"),
  "An app can have at most 200 external incidents": tr(
    "An app can have at most 200 incidents",
    "Una app puede tener como máximo 200 incidencias",
  ),
  "Invalid service": tr("Check the name and the environment", "Revisa el nombre y el entorno"),
  "Invalid credential": tr("Check the name, the environment and the service", "Revisa el nombre, el entorno y el servicio"),
  "An app can have at most 20 backend credentials": tr(
    "An app can have at most 20 credentials of backends",
    "Una app puede tener como máximo 20 credenciales de backends",
  ),
  "Invalid filters": tr("Check the filters", "Revisa los filtros"),
  "Invalid monitor": tr("Check the monitor fields", "Revisa los campos del monitor"),
  "Pulso cannot monitor that address": tr(
    "Pulso does not connect to that address or port. Whoever runs the server can allow it.",
    "Pulso no se conecta a esa dirección o puerto. Puede permitirlo quien administra el servidor.",
  ),
  "A service with that name already exists in that environment": tr(
    "A service with that name already exists in that environment",
    "Ya existe un servicio con ese nombre en ese entorno",
  ),
  "A monitor with that name already exists in that service": tr(
    "A monitor with that name already exists in that service",
    "Ya existe un monitor con ese nombre en ese servicio",
  ),
  "An app can have at most 50 services": tr(
    "An app can have at most 50 services",
    "Una app puede tener como máximo 50 servicios",
  ),
  "An app can have at most 50 monitors": tr(
    "An app can have at most 50 monitors",
    "Una app puede tener como máximo 50 monitores",
  ),
  "This server has no room for more checks. Use a longer interval": tr(
    "This server has no room for more checks. Use a longer interval.",
    "Este servidor no admite más comprobaciones. Usa un intervalo más largo.",
  ),
  "Monitoring is off on this server": tr(
    "Monitoring is off on this server",
    "La monitorización está desactivada en este servidor",
  ),
  "The monitor is paused": tr("The monitor is paused", "El monitor está en pausa"),
  "It was checked a moment ago": tr("It was checked a moment ago", "Se comprobó hace un momento"),
  "Too many checks right now. Try again in a minute": tr(
    "Too many checks right now. Try again in a minute.",
    "Hay demasiadas comprobaciones ahora. Prueba en un minuto.",
  ),
  "Invalid note": tr("Write a note of up to 500 characters", "Escribe una nota de hasta 500 caracteres"),
  "That incident already ended": tr("That incident already ended", "Ese incidente ya terminó"),
  "An incident can have at most 20 notes": tr(
    "An incident can have at most 20 notes",
    "Un incidente puede tener como máximo 20 notas",
  ),
  "Invalid maintenance": tr(
    "Check the times: the end goes after the start and after now, 14 days later at most",
    "Revisa las horas: el final va después del inicio y de ahora, 14 días más tarde como máximo",
  ),
  "That maintenance already ended": tr("That maintenance already ended", "Ese mantenimiento ya terminó"),
  "Someone changed that maintenance meanwhile": tr(
    "Someone changed that maintenance meanwhile. Open it again.",
    "Alguien cambió ese mantenimiento mientras tanto. Ábrelo de nuevo.",
  ),
  "An app can have at most 100 maintenance windows ahead": tr(
    "An app can have at most 100 maintenance windows ahead",
    "Una app puede tener como máximo 100 mantenimientos por delante",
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
  if (!changesData(init.method ?? "GET", path)) return send<T>(path, init);
  // Before and after: a report read while the server writes may already be out of date.
  forgetReports();
  try {
    return await send<T>(path, init);
  } finally {
    forgetReports();
  }
}

async function send<T>(path: string, init: { method?: string; body?: unknown }): Promise<T> {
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
  // The session ended, or this person can no longer see something: what they saw before must not come back.
  if ([401, 403, 404].includes(res.status)) forgetReports();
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
