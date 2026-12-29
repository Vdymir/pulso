// What an incident of a service says, in words.
import type { IncidentEntry, MaintenanceWindow, ServiceIncident } from "../../api.ts";
import { date } from "../../format.ts";
import { tr } from "../../locale.ts";
import { reasonText, spanText } from "./text.ts";

const has = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key]! : key);

const END: Record<string, string> = {
  recovered: tr("Recovered", "Recuperado"),
  paused: tr("The monitor was paused", "El monitor se puso en pausa"),
  target_changed: tr("The monitor checks something else now", "El monitor ahora comprueba otra cosa"),
  deleted: tr("The monitor was deleted", "El monitor se borró"),
  unobserved: tr("There were no results for too long", "Pasó demasiado tiempo sin resultados"),
};
export const endText = (reason: string | null) => (reason === null ? "" : has(END, reason));

/** "Unexpected status (503) × 12, No answer in time × 3", the most common first. */
export const reasonsText = ({ reasons }: ServiceIncident) =>
  Object.entries(reasons)
    .sort(([, a], [, b]) => b - a)
    .map(([reason, n]) => `${reasonText(reason)} × ${n}`)
    .join(", ");
export const failureText = ({ reason, status }: ServiceIncident["first"]) =>
  reason === null ? "—" : `${reasonText(reason)}${status === null ? "" : ` (${status})`}`;

export const startText = (x: ServiceIncident) =>
  x.startedExact ? date(x.startedAt) : tr(`${date(x.startedAt)} or before`, `${date(x.startedAt)} o antes`);

const ENTRY: Record<string, string> = {
  recovered: tr("It recovered", "Se recuperó"),
  reopened: tr("It fell again soon after, so the incident went on", "Volvió a caer poco después, y el incidente siguió"),
  ended: tr("The incident ended without a recovery", "El incidente terminó sin una recuperación"),
  acknowledged: tr("Acknowledged", "Reconocido"),
  unacknowledged: tr("Not acknowledged any more", "Ya no está reconocido"),
};
export const entryText = (entry: IncidentEntry) => {
  if (entry.kind === "note") return entry.text ?? "";
  if (entry.kind === "unobserved") {
    const span = spanText(entry.at - (entry.from ?? entry.at));
    return tr(`Pulso was not looking for ${span}`, `Pulso no miraba durante ${span}`);
  }
  return has(ENTRY, entry.kind);
};

const STAGE: Record<string, string> = {
  down: tr("Told that it was down", "Avisado de la caída"),
  recovered: tr("Told that it recovered", "Avisado de la recuperación"),
  ended: tr("Told that it is not watched any more", "Avisado de que ya no se vigila"),
};
export const stageText = (stage: string) => has(STAGE, stage);

/** "2026-12-28 12:05 UTC", the same for everyone who reads it. */
export const utcText = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
/** A time of UTC in the field of a form, and back. */
export const toField = (at: number) => new Date(at).toISOString().slice(0, 16);
export const fromField = (value: string) => Date.parse(`${value}Z`);
export const windowText = (w: MaintenanceWindow) =>
  tr(`${utcText(w.startsAt)} to ${utcText(w.endsAt)}`, `${utcText(w.startsAt)} a ${utcText(w.endsAt)}`);
export const windowTarget = (w: MaintenanceWindow) =>
  `${w.service.name} (${w.service.environment})${w.monitor ? `, ${w.monitor.name}` : ""}`;
