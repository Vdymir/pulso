// Roles, token scopes and expiry choices.
import type { AppInfo, Role, TokenScope } from "../api.ts";
import { tr } from "../locale.ts";

export const ROLES: { id: Role; description: string }[] = [
  {
    id: "viewer",
    description: tr(
      "Sees reports for their apps. Cannot change anything.",
      "Ve los informes de sus apps. No puede cambiar nada.",
    ),
  },
  {
    id: "editor",
    description: tr(
      "Also changes flags and the status of issues and feedback, and uploads source maps.",
      "Además cambia flags y el estado de incidencias y feedback, y sube source maps.",
    ),
  },
  {
    id: "admin",
    description: tr(
      "Full control of every app, app settings, members and API tokens.",
      "Control total de todas las apps, sus ajustes, los miembros y los tokens de API.",
    ),
  },
];

export const SCOPES: { id: TokenScope; label: string; description: string }[] = [
  {
    id: "read",
    label: tr("Read", "Lectura"),
    description: tr("Read reports, events, errors, revenue and flags.", "Leer informes, eventos, errores, ingresos y flags."),
  },
  {
    id: "write",
    label: tr("Write", "Escritura"),
    description: tr(
      "Change flags and the status of issues and feedback, and link fixes to issues.",
      "Cambiar flags y el estado de incidencias y feedback, y vincular correcciones.",
    ),
  },
  {
    id: "sourcemaps",
    label: "Source maps",
    description: tr("Upload source maps, for example from CI.", "Subir source maps, por ejemplo desde CI."),
  },
  {
    id: "ota",
    label: tr("Publish OTA updates", "Publicar OTA"),
    description: tr(
      "Publish and list signed Expo updates of the chosen apps, and change their rollouts, for example from CI. It cannot read reports or change settings.",
      "Publicar y listar actualizaciones firmadas de Expo de las apps elegidas, y cambiar su distribución, por ejemplo desde CI. No permite leer informes ni cambiar ajustes.",
    ),
  },
  {
    id: "releases",
    label: tr("Register releases", "Registrar versiones"),
    description: tr(
      "Register and read the releases and deployments of the chosen apps, for example from CI. It cannot read reports, change settings or publish updates.",
      "Registrar y leer las versiones y despliegues de las apps elegidas, por ejemplo desde CI. No permite leer informes, cambiar ajustes ni publicar actualizaciones.",
    ),
  },
  {
    id: "manage",
    label: tr("Manage apps", "Gestionar apps"),
    description: tr(
      "Create, rename and delete apps, rotate keys, publish OTA updates, register releases and erase user data.",
      "Crear, renombrar y borrar apps, rotar claves, publicar actualizaciones OTA, registrar versiones y borrar datos de usuarios.",
    ),
  },
];

/** Scopes for one job in CI. The server only creates their tokens for chosen apps, never for all of them. */
export const needsChosenApps = (scopes: TokenScope[]) => scopes.includes("ota") || scopes.includes("releases");

export const PRESETS: { label: string; name: string; scopes: TokenScope[] }[] = [
  { label: tr("MCP (read only)", "MCP (solo lectura)"), name: "MCP", scopes: ["read"] },
  { label: tr("CI source maps", "Source maps en CI"), name: "CI source maps", scopes: ["sourcemaps"] },
  { label: tr("CI OTA updates", "OTA en CI"), name: "CI OTA updates", scopes: ["ota"] },
  { label: tr("CI releases", "Versiones en CI"), name: "CI releases", scopes: ["releases"] },
];

export const EXPIRY: { value: string; label: string }[] = [
  { value: "30", label: tr("30 days", "30 días") },
  { value: "90", label: tr("90 days", "90 días") },
  { value: "365", label: tr("1 year", "1 año") },
  { value: "never", label: tr("Never", "Nunca") },
];

/** The row that opened the dialog is gone, so focus goes to the title of its section. */
export const focusSection = (id: string) =>
  requestAnimationFrame(() => document.getElementById(id)?.querySelector<HTMLElement>("h2")?.focus());

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** "All apps" or the names of the chosen apps. */
export const appsText = (appIds: string[] | null, apps: AppInfo[]) => {
  if (appIds === null) return tr("All apps", "Todas las apps");
  if (appIds.length === 0) return tr("No apps", "Ninguna app");
  return appIds.map((id) => apps.find((a) => a.id === id)?.name ?? id).join(", ");
};
