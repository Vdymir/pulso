// What the activity log says about monitored services, their incidents, their maintenance, the external probes and the credentials of backends.
import type { AuditEntry } from "../api.ts";
import { tr } from "../locale.ts";
import { quote } from "./text.ts";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const utc = (at: unknown) => (typeof at === "number" ? `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "?");

/** A sentence, or null when the entry is about something else. */
export const describeService = ({ action, details, target }: AuditEntry): string | null => {
  const d = details ?? {};
  const name = quote(text(d.name) || (target ?? ""));
  const service = text(d.service);
  const incident = tr(
    `the incident of ${name}${service && ` in ${service}`}`,
    `el incidente de ${name}${service && ` en ${service}`}`,
  );
  switch (action) {
    case "service.create":
      return tr(`Created service ${name}`, `Creó el servicio ${name}`);
    case "service.update":
      return tr(`Changed service ${name}`, `Cambió el servicio ${name}`);
    case "service.delete":
      return tr(`Deleted service ${name}`, `Borró el servicio ${name}`);
    case "service.telemetry":
      return tr(`Changed what links service ${name} to the app`, `Cambió lo que une el servicio ${name} con la app`);
    case "monitor.create":
      return tr(`Created monitor ${name}`, `Creó el monitor ${name}`);
    case "monitor.update":
      return tr(`Changed monitor ${name}`, `Cambió el monitor ${name}`);
    case "monitor.delete":
      return tr(`Deleted monitor ${name}`, `Borró el monitor ${name}`);
    case "monitor.check":
      return tr(`Checked monitor ${name}`, `Comprobó el monitor ${name}`);
    case "service_incident.acknowledge":
      return tr(`Acknowledged ${incident}`, `Reconoció ${incident}`);
    case "service_incident.unacknowledge":
      return tr(`Withdrew the acknowledgement of ${incident}`, `Quitó el reconocimiento de ${incident}`);
    case "service_incident.note":
      return tr(`Wrote a note in ${incident}`, `Escribió una nota en ${incident}`);
    case "service_incident.note_delete":
      return tr(`Deleted a note of ${incident}`, `Borró una nota de ${incident}`);
    case "maintenance.create":
    case "maintenance.update": {
      const span = tr(`from ${utc(d.startsAt)} to ${utc(d.endsAt)}`, `de ${utc(d.startsAt)} a ${utc(d.endsAt)}`);
      return action === "maintenance.create"
        ? tr(`Planned maintenance of ${name} ${span}`, `Planificó el mantenimiento de ${name} ${span}`)
        : tr(`Changed the maintenance of ${name}: ${span}`, `Cambió el mantenimiento de ${name}: ${span}`);
    }
    case "maintenance.end":
      return tr(`Ended or cancelled the maintenance of ${name}`, `Terminó o canceló el mantenimiento de ${name}`);
    case "probe.create":
      return tr(`Created probe ${name}`, `Creó la sonda ${name}`);
    case "probe.update":
      return tr(`Changed probe ${name}`, `Cambió la sonda ${name}`);
    case "probe.rotate":
      return tr(`Replaced the credential of probe ${name}`, `Reemplazó la credencial de la sonda ${name}`);
    case "probe.delete":
      return tr(`Deleted probe ${name}`, `Borró la sonda ${name}`);
    case "backend_credential.create":
      return tr(`Created backend credential ${name}`, `Creó la credencial de backend ${name}`);
    case "backend_credential.update":
      return tr(
        `Changed what backend credential ${name} may write`,
        `Cambió lo que puede escribir la credencial de backend ${name}`,
      );
    case "backend_credential.rotate":
      return tr(`Replaced the secret of backend credential ${name}`, `Reemplazó el secreto de la credencial de backend ${name}`);
    case "backend_credential.revoke":
      return tr(`Revoked backend credential ${name}`, `Revocó la credencial de backend ${name}`);
    default:
      return null;
  }
};
