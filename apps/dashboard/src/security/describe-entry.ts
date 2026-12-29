// Turns an audit entry into a sentence.
import type { AuditEntry } from "../api.ts";
import { date, int } from "../format.ts";
import { tr } from "../locale.ts";
import { MODULES } from "../modules.ts";
import { count, list, plural, quote } from "./text.ts";

const ROLE_NOUNS: Record<string, string> = {
  admin: tr("admin", "administrador"),
  editor: tr("editor", "editor"),
  viewer: tr("viewer", "lector"),
};
const PERMISSIONS: Record<string, string> = {
  read: tr("read", "lectura"),
  write: tr("write", "escritura"),
  sourcemaps: "source maps",
  ota: tr("publish OTA updates", "publicar actualizaciones OTA"),
  manage: tr("manage apps", "gestionar apps"),
  admin: tr("admin", "administración"),
};
const ISSUE_STATUS: Record<string, string> = {
  open: tr("open", "abierta"),
  resolved: tr("resolved", "resuelta"),
  ignored: tr("ignored", "ignorada"),
};
const FEEDBACK_STATUS: Record<string, string> = {
  new: tr("new", "nuevo"),
  planned: tr("planned", "planificado"),
  done: tr("done", "hecho"),
  dismissed: tr("dismissed", "descartado"),
};
const RUN_STATUS: Record<string, string> = {
  draft: tr("draft", "borrador"),
  running: tr("running", "en curso"),
  stopped: tr("stopped", "detenido"),
};
const FREQUENCY: Record<string, string> = {
  daily: tr("daily", "diario"),
  weekly: tr("weekly", "semanal"),
};
const RETENTION: Record<string, string> = {
  analyticsDays: tr("analytics", "analítica"),
  errorsDays: tr("errors", "errores"),
  feedbackDays: "feedback",
  screenshotDays: tr("screenshots", "capturas"),
  revenueDays: tr("revenue", "ingresos"),
};
const moduleNames = (ids: unknown[]) => list(ids.map((id) => MODULES.find((m) => m.id === id)?.name ?? String(id)));
export const word = (table: Record<string, string>, value: unknown) => {
  const key = String(value);
  return Object.hasOwn(table, key) ? table[key]! : key;
};
export const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : null);

/** What people save in an app: its name in English, and in Spanish with its article. */
const SAVED: Record<string, [en: string, es: string]> = {
  report: ["report", "el informe"],
  cohort: ["cohort", "la cohorte"],
  experiment: ["experiment", "el experimento"],
  survey: ["survey", "la encuesta"],
  alert: ["alert rule", "la regla de alerta"],
  digest: ["digest", "el resumen"],
  incident: ["external incident", "la incidencia externa"],
  service: ["service", "el servicio"],
  monitor: ["monitor", "el monitor"],
};

/** A readable sentence for an audit entry. Unknown actions read as their name and target. */
export const describeEntry = (entry: AuditEntry, appName: (id: string) => string | null): string => {
  const d = entry.details ?? {};
  const target = entry.target ?? "";
  const email = str(d.email) ?? target;
  const app = entry.appId ? appName(entry.appId) : null;
  const appsText = (ids: unknown) =>
    ids === null
      ? tr("all apps", "todas las apps")
      : Array.isArray(ids) && ids.length
        ? list(ids.map((id) => appName(String(id)) ?? String(id)))
        : tr("no apps", "ninguna app");
  const name = quote(str(d.name) ?? target);
  const destinations = Array.isArray(d.destinations) ? list(d.destinations.map(String)) : "";
  const saved = SAVED[entry.action.split(".")[0]!] ?? ["", ""];

  switch (entry.action) {
    case "auth.login":
      return d.method === "token"
        ? tr("Signed in with the admin token", "Entró con el token de administrador")
        : tr("Signed in", "Entró");
    case "auth.login_failed":
      return target
        ? tr(`Failed sign-in for ${target}`, `Intento fallido de entrar como ${target}`)
        : tr("Failed sign-in with an admin token", "Intento fallido de entrar con un token de administrador");
    case "auth.logout":
      return tr("Signed out", "Salió");
    case "auth.invite_accepted":
      return tr("Accepted the invitation and chose a password", "Aceptó la invitación y eligió una contraseña");
    case "auth.password_changed":
      return tr("Changed their password", "Cambió su contraseña");
    case "auth.password_failed":
      return tr(
        "Failed to change their password: the current one was wrong",
        "Intentó cambiar su contraseña sin acertar la actual",
      );
    case "auth.sessions_closed": {
      const closed = Number(d.closed) || 0;
      return tr(
        `Signed out of ${plural(closed, "other session", "other sessions")}`,
        `Cerró ${plural(closed, "sesión", "sesiones")} en otros navegadores`,
      );
    }
    case "member.invite": {
      const where = d.role === "admin" ? "" : ` ${tr("for", "para")} ${appsText(d.appIds ?? null)}`;
      return tr(
        `Invited ${email} as ${word(ROLE_NOUNS, d.role)}${where}`,
        `Invitó a ${email} como ${word(ROLE_NOUNS, d.role)}${where}`,
      );
    }
    case "member.update": {
      const changes = [
        str(d.name) !== null && tr(`name ${quote(str(d.name) ?? "")}`, `nombre ${quote(str(d.name) ?? "")}`),
        d.role !== undefined && tr(`role ${word(ROLE_NOUNS, d.role)}`, `rol ${word(ROLE_NOUNS, d.role)}`),
        d.appIds !== undefined && `apps: ${appsText(d.appIds)}`,
      ].filter((c): c is string => !!c);
      return changes.length
        ? tr(`Changed ${email}: ${changes.join(", ")}`, `Cambió a ${email}: ${changes.join(", ")}`)
        : tr(`Changed ${email}`, `Cambió a ${email}`);
    }
    case "member.reset":
      return tr(`Reset access for ${email}`, `Restableció el acceso de ${email}`);
    case "member.remove":
      return tr(`Removed ${email}`, `Quitó a ${email}`);
    case "token.create": {
      const scopes = Array.isArray(d.scopes) ? list(d.scopes.map((s) => word(PERMISSIONS, s))) : "";
      const expires =
        typeof d.expiresAt === "number"
          ? tr(`expires ${date(d.expiresAt)}`, `caduca el ${date(d.expiresAt)}`)
          : tr("never expires", "no caduca");
      return tr(
        `Created API token ${name}: ${scopes} on ${appsText(d.appIds ?? null)}, ${expires}`,
        `Creó el token de API ${name}: ${scopes} en ${appsText(d.appIds ?? null)}, ${expires}`,
      );
    }
    case "token.revoke":
      return tr(`Revoked API token ${target}`, `Revocó el token de API ${target}`);
    case "app.create":
      return tr(`Created app ${quote(str(d.name) ?? target)}`, `Creó la app ${quote(str(d.name) ?? target)}`);
    case "app.update": {
      const changes = [
        str(d.name) !== null && tr(`renamed it to ${quote(str(d.name) ?? "")}`, `la renombró a ${quote(str(d.name) ?? "")}`),
        d.signingSecret === "set" && tr("set the RevenueCat signing secret", "definió el signing secret de RevenueCat"),
        d.signingSecret === "removed" && tr("removed the RevenueCat signing secret", "quitó el signing secret de RevenueCat"),
        Array.isArray(d.modules) &&
          tr(`set its modules to ${moduleNames(d.modules)}`, `dejó estos módulos: ${moduleNames(d.modules)}`),
      ].filter((c): c is string => !!c);
      return changes.length
        ? tr(`Changed app settings: ${list(changes)}`, `Cambió los ajustes de la app: ${list(changes)}`)
        : tr("Changed app settings", "Cambió los ajustes de la app");
    }
    case "app.rotate_key":
      return tr("Rotated the public key", "Rotó la clave pública");
    case "app.delete":
      return tr(`Deleted app ${quote(str(d.name) ?? target)}`, `Borró la app ${quote(str(d.name) ?? target)}`);
    case "sourcemap.upload": {
      const build = [str(d.platform), str(d.release)].filter(Boolean).join(" ");
      return tr(
        `Uploaded a source map for ${str(d.file) ?? "?"}${build ? ` (${build})` : ""}`,
        `Subió un source map de ${str(d.file) ?? "?"}${build ? ` (${build})` : ""}`,
      );
    }
    case "debugfile.upload":
    case "debugfile.delete": {
      const removed = entry.action === "debugfile.delete";
      const what =
        d.kind === "r8"
          ? tr(
              `the R8 mapping of ${str(d.release) ?? "?"} (${str(d.build) ?? "?"})`,
              `el mapping de R8 de ${str(d.release) ?? "?"} (${str(d.build) ?? "?"})`,
            )
          : d.kind === "elf"
            ? tr(`the ELF symbols ${quote(str(d.name) ?? "?")}`, `los símbolos ELF ${quote(str(d.name) ?? "?")}`)
            : tr(`the dSYM ${quote(str(d.name) ?? "?")}`, `el dSYM ${quote(str(d.name) ?? "?")}`);
      return removed ? tr(`Deleted ${what}`, `Borró ${what}`) : tr(`Uploaded ${what}`, `Subió ${what}`);
    }
    case "ota.settings":
      return d.enabled === false
        ? tr("Turned OTA updates off", "Desactivó las actualizaciones OTA")
        : tr("Turned OTA updates on", "Activó las actualizaciones OTA");
    case "ota.publish": {
      const platforms = Array.isArray(d.platforms) ? list(d.platforms.map(String)) : "?";
      const share = typeof d.percentage === "number" ? tr(` to ${d.percentage}%`, ` al ${d.percentage} %`) : "";
      const where = `${platforms} (${str(d.channel) ?? "?"})${share}`;
      return d.rollback === true
        ? tr(`Rolled back the OTA update of ${where}`, `Revirtió la actualización OTA de ${where}`)
        : tr(`Published an OTA update for ${where}`, `Publicó una actualización OTA para ${where}`);
    }
    case "ota.rollout": {
      const which = `${str(d.platform) ?? "?"} (${str(d.channel) ?? "?"})`;
      const share = typeof d.percentage === "number" ? d.percentage : "?";
      switch (d.status) {
        case "paused":
          return tr(`Paused the OTA rollout for ${which} at ${share}%`, `Pausó la distribución OTA de ${which} al ${share} %`);
        case "cancelled":
          return tr(
            `Cancelled the OTA rollout for ${which} at ${share}%`,
            `Canceló la distribución OTA de ${which} al ${share} %`,
          );
        case "completed":
          return tr(`Offered the OTA update for ${which} to everyone`, `Ofreció a todos la actualización OTA de ${which}`);
        default:
          return d.percentage === d.previousPercentage
            ? tr(`Resumed the OTA rollout for ${which} at ${share}%`, `Reanudó la distribución OTA de ${which} al ${share} %`)
            : tr(`Raised the OTA rollout for ${which} to ${share}%`, `Subió la distribución OTA de ${which} al ${share} %`);
      }
    }
    case "ota.rollout.auto_pause": {
      const which = `${str(d.platform) ?? "?"} (${str(d.channel) ?? "?"})`;
      const share = str(d.percentage) ?? "?";
      const by = str(d.approvedBy) ?? "?";
      return tr(
        `Paused the OTA rollout for ${which} at ${share}% by itself, as ${by} approved`,
        `Pausó por su cuenta la distribución OTA de ${which} al ${share} %, como aprobó ${by}`,
      );
    }
    case "ota.policy.approve":
      return tr(`Allowed automatic pauses in the channel ${target}`, `Permitió las pausas automáticas en el canal ${target}`);
    case "ota.policy.revoke":
      return tr(`Revoked automatic pauses in the channel ${target}`, `Revocó las pausas automáticas en el canal ${target}`);
    case "release.register":
      return tr(`Registered release ${quote(target)}`, `Registró la versión ${quote(target)}`);
    case "release.delete":
      return tr(`Deleted release ${quote(target)} from the registry`, `Borró del registro la versión ${quote(target)}`);
    case "recommendation.settings": {
      const changed = d.after && typeof d.after === "object" ? Object.keys(d.after) : [];
      const what = changed.length ? `: ${list(changed)}` : "";
      return tr(
        `Changed the thresholds of release recommendations${what}`,
        `Cambió los umbrales de las recomendaciones de versiones${what}`,
      );
    }
    case "deployment.register":
    case "deployment.delete": {
      const what = `${quote(target)} (${str(d.releaseId) ?? "?"}, ${str(d.environment) ?? "?"})`;
      return entry.action === "deployment.register"
        ? tr(`Registered deployment ${what}`, `Registró el despliegue ${what}`)
        : tr(`Deleted deployment ${what} from the registry`, `Borró del registro el despliegue ${what}`);
    }
    case "user.export":
      return tr(`Exported the data of user ${target}`, `Exportó los datos del usuario ${target}`);
    case "user.erase":
      return tr(`Erased the data of user ${target}`, `Borró los datos del usuario ${target}`);
    case "privacy.update": {
      const retention = d.retention && typeof d.retention === "object" ? (d.retention as Record<string, unknown>) : {};
      const kept = Object.entries(retention)
        .filter(([, days]) => typeof days === "number")
        .map(([key, days]) =>
          tr(`${word(RETENTION, key)} ${int(days as number)} days`, `${word(RETENTION, key)} ${int(days as number)} días`),
        );
      const deleted =
        d.deleted && typeof d.deleted === "object"
          ? Object.values(d.deleted as Record<string, unknown>).reduce<number>(
              (sum, v) => sum + (typeof v === "number" ? v : 0),
              0,
            )
          : 0;
      const changes = [
        typeof d.scrub === "boolean" &&
          (d.scrub ? tr("scrubbing on", "limpieza activada") : tr("scrubbing off", "limpieza desactivada")),
        Array.isArray(d.scrubKeys) &&
          d.scrubKeys.length > 0 &&
          count(d.scrubKeys.length, ["extra key", "extra keys"], ["clave extra", "claves extra"]),
        kept.length ? kept.join(", ") : tr("keep data forever", "conservar los datos para siempre"),
        deleted > 0 &&
          count(
            deleted,
            ["old record deleted", "old records deleted"],
            ["registro antiguo borrado", "registros antiguos borrados"],
          ),
      ].filter((c): c is string => !!c);
      return tr(`Changed privacy settings: ${changes.join(", ")}`, `Cambió los ajustes de privacidad: ${changes.join(", ")}`);
    }
    case "app.limits":
      return d.eventsPerMinute === null
        ? tr("Set the ingest limit to the server default", "Puso el límite de ingesta por defecto del servidor")
        : d.eventsPerMinute === 0
          ? tr("Removed the ingest limit", "Quitó el límite de ingesta")
          : tr(
              `Set the ingest limit to ${int(Number(d.eventsPerMinute))} events per minute`,
              `Puso el límite de ingesta en ${int(Number(d.eventsPerMinute))} eventos por minuto`,
            );
    case "issue.update":
      return tr(
        `Marked issue ${target} as ${word(ISSUE_STATUS, d.status)}`,
        `Marcó la incidencia ${target} como ${word(ISSUE_STATUS, d.status)}`,
      );
    case "issue.export":
      return tr(`Took the diagnostic of issue ${target}`, `Obtuvo el diagnóstico de la incidencia ${target}`);
    case "issue.fix.report": {
      const what = `${str(d.fixId) ?? "?"}: ${Array.isArray(d.reported) ? d.reported.join(", ") : "?"}`;
      return tr(
        `Reported on a fix of issue ${target}, ${what}`,
        `Declaró sobre una corrección de la incidencia ${target}, ${what}`,
      );
    }
    case "issue.fix.delete":
      return tr(
        `Deleted the fix attempt ${str(d.fixId) ?? "?"} of issue ${target}`,
        `Borró el intento de corrección ${str(d.fixId) ?? "?"} de la incidencia ${target}`,
      );
    case "issue.fix.review":
      return tr(
        `Corrected the check of the fix ${str(d.fixId) ?? "?"} of issue ${target}`,
        `Corrigió la comprobación de la corrección ${str(d.fixId) ?? "?"} de la incidencia ${target}`,
      );
    case "feedback.update":
      return tr(
        `Marked feedback ${target} as ${word(FEEDBACK_STATUS, d.status)}`,
        `Marcó el feedback ${target} como ${word(FEEDBACK_STATUS, d.status)}`,
      );
    case "flag.update": {
      const rules = typeof d.rules === "number" ? d.rules : 0;
      const rollout = d.rollout && typeof d.rollout === "object" ? str((d.rollout as Record<string, unknown>).percentage) : null;
      const changes = [
        d.enabled === false ? tr("disabled", "desactivado") : tr("enabled", "activado"),
        rules > 0 && count(rules, ["rule", "rules"], ["regla", "reglas"]),
        rollout !== null && tr(`${rollout}% rollout`, `despliegue al ${rollout} %`),
      ].filter((c): c is string => !!c);
      const where = app ? tr(` in ${app}`, ` en ${app}`) : "";
      return tr(
        `Changed flag ${target}${where}: ${changes.join(", ")}`,
        `Cambió el flag ${target}${where}: ${changes.join(", ")}`,
      );
    }
    case "flag.delete": {
      const where = app ? tr(` in ${app}`, ` en ${app}`) : "";
      return tr(`Deleted flag ${target}${where}`, `Borró el flag ${target}${where}`);
    }
    case "report.create":
    case "cohort.create":
    case "experiment.create":
    case "survey.create":
    case "incident.create":
    case "service.create":
    case "monitor.create":
      return tr(`Created ${saved[0]} ${name}`, `Creó ${saved[1]} ${name}`);
    case "report.update":
    case "cohort.update":
    case "survey.update":
    case "incident.update":
    case "service.update":
    case "monitor.update":
      return tr(`Changed ${saved[0]} ${name}`, `Cambió ${saved[1]} ${name}`);
    case "experiment.update": {
      const status =
        d.previousStatus === undefined
          ? ""
          : tr(
              `: from ${word(RUN_STATUS, d.previousStatus)} to ${word(RUN_STATUS, d.status)}`,
              `: de ${word(RUN_STATUS, d.previousStatus)} a ${word(RUN_STATUS, d.status)}`,
            );
      return tr(`Changed ${saved[0]} ${name}${status}`, `Cambió ${saved[1]} ${name}${status}`);
    }
    case "report.delete":
    case "cohort.delete":
    case "experiment.delete":
    case "survey.delete":
    case "alert.delete":
    case "digest.delete":
    case "incident.delete":
    case "service.delete":
    case "monitor.delete":
      return tr(`Deleted ${saved[0]} ${name}`, `Borró ${saved[1]} ${name}`);
    case "monitor.check":
      return tr(`Checked monitor ${name}`, `Comprobó el monitor ${name}`);
    case "survey.start":
      return tr(`Started survey ${name}`, `Puso en marcha la encuesta ${name}`);
    case "survey.stop":
      return tr(`Stopped survey ${name}`, `Detuvo la encuesta ${name}`);
    case "alert.create":
    case "alert.update":
    case "digest.create":
    case "digest.update": {
      const settings = [
        d.enabled === false && tr("paused", "en pausa"),
        d.frequency !== undefined && word(FREQUENCY, d.frequency),
        destinations && tr(`sent to ${destinations}`, `con envío a ${destinations}`),
      ].filter((c): c is string => !!c);
      const detail = settings.length ? `: ${settings.join(", ")}` : "";
      return entry.action.endsWith(".create")
        ? tr(`Created ${saved[0]} ${name}${detail}`, `Creó ${saved[1]} ${name}${detail}`)
        : tr(`Changed ${saved[0]} ${name}${detail}`, `Cambió ${saved[1]} ${name}${detail}`);
    }
    case "alert.test":
      return tr(`Sent a test notification to ${target}`, `Envió una notificación de prueba a ${target}`);
    case "digest.test":
      return tr(
        `Sent digest ${name} now${destinations ? ` to ${destinations}` : ""}`,
        `Envió ahora el resumen ${name}${destinations ? ` a ${destinations}` : ""}`,
      );
    case "alert.failed": {
      const attempts = typeof d.attempts === "number" ? d.attempts : 1;
      const error = str(d.error) ? `: ${str(d.error)}` : "";
      return tr(
        `Could not deliver a notification to ${target} after ${plural(attempts, "attempt", "attempts")}${error}`,
        `No pudo entregar una notificación a ${target} tras ${plural(attempts, "intento", "intentos")}${error}`,
      );
    }
    case "access.denied": {
      const request = `${str(d.method) ?? ""} ${str(d.route) ?? ""}`.trim();
      const reason =
        d.reason === "permission"
          ? tr(`needs ${word(PERMISSIONS, d.needs)}`, `requiere ${word(PERMISSIONS, d.needs)}`)
          : d.reason === "app"
            ? tr("app outside their access", "app fuera de su acceso")
            : null;
      return tr(`Denied ${request}`, `Denegó ${request}`) + (reason ? ` (${reason})` : "");
    }
    default:
      return target ? `${entry.action}: ${target}` : entry.action;
  }
};
