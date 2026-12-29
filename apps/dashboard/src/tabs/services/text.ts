// What monitors say, in words.
import type { CheckResult, Monitor, MonitorCertificate, MonitorChange, MonitorSettings } from "../../api.ts";
import { counted, date, ms } from "../../format.ts";
import { locale, tr } from "../../locale.ts";

const REASONS: Record<string, string> = {
  status: tr("Unexpected status", "Estado inesperado"),
  text: tr("The expected text is missing", "Falta el texto esperado"),
  timeout: tr("No answer in time", "Sin respuesta a tiempo"),
  connection: tr("Could not connect", "No se pudo conectar"),
  tls: tr("TLS or certificate error", "Error de TLS o del certificado"),
  dns_not_found: tr("The host does not exist", "El host no existe"),
  bad_response: tr("The answer could not be read", "No se pudo leer la respuesta"),
  redirects: tr("Redirect not allowed", "Redirección no permitida"),
  blocked: tr("Pulso does not connect to that address", "Pulso no se conecta a esa dirección"),
  no_network: tr("Pulso has no network", "Pulso no tiene red"),
  dns_unavailable: tr("Pulso could not ask DNS", "Pulso no pudo consultar el DNS"),
  internal: tr("The check itself failed", "Falló la propia comprobación"),
};
const UNKNOWN: Record<string, string> = {
  never_checked: tr("Not checked yet", "Aún sin comprobar"),
  confirming: tr("Waiting for more results", "A la espera de más resultados"),
  stale: tr("No recent results", "Sin resultados recientes"),
  monitoring_off: tr("Monitoring is off", "La monitorización está desactivada"),
};
const word = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key]! : key);

export const reasonText = (reason: string) => word(REASONS, reason);

/** "Unexpected status (503)", or "OK (200)". */
export const resultText = ({ reason, status }: CheckResult) => {
  const text = reason === null ? "OK" : word(REASONS, reason);
  return status === null ? text : `${text} (${status})`;
};
export const unknownText = (reason: string | null) =>
  reason === null ? "" : Object.hasOwn(UNKNOWN, reason) ? UNKNOWN[reason]! : word(REASONS, reason);

/** "every 5 min", as short as the number allows. */
export const intervalText = (seconds: number) => {
  const [n, unit] = seconds % 3600 === 0 ? [seconds / 3600, "h"] : seconds % 60 === 0 ? [seconds / 60, "min"] : [seconds, "s"];
  return tr(`every ${n} ${unit}`, `cada ${n} ${unit}`);
};
export const durationText = (result: CheckResult) => ms(result.durationMs);

export const settingsOf = (m: Monitor): MonitorSettings => ({
  name: m.name,
  url: m.url,
  method: m.method,
  intervalSeconds: m.intervalSeconds,
  timeoutMs: m.timeoutMs,
  expectedStatus: m.expectedStatus,
  expectedText: m.expectedText,
  maxRedirects: m.maxRedirects,
  failAfter: m.failAfter,
  recoverAfter: m.recoverAfter,
  paused: m.paused,
});

/** A share as a percentage that never rounds up to 100% nor down to 0% what is not. */
export const shareText = (share: number | null, digits = 3) => {
  if (share === null) return "—";
  const step = 10 ** digits;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: digits });
  const floor = Math.floor(share * 100 * step) / step;
  const text = share > 0 && floor === 0 ? `< ${number.format(1 / step)}` : number.format(floor);
  return `${text}${tr("%", " %")}`;
};

const UNITS = [
  [86_400, "d"],
  [3_600, "h"],
  [60, "min"],
  [1, "s"],
] as const;
/** "2 h 5 min": the two largest units. */
export const spanText = (milliseconds: number) => {
  let left = Math.round(milliseconds / 1000);
  const parts: string[] = [];
  for (const [size, unit] of UNITS) {
    const n = Math.floor(left / size);
    left -= n * size;
    if (n > 0) parts.push(`${n} ${unit}`);
    else if (parts.length > 0) break;
    if (parts.length === 2) break;
  }
  return parts.join(" ") || "0 s";
};

const PROBLEMS: Record<string, string> = {
  expired: tr("It, or one that signs it, expired", "Caducó, o caducó uno de los que lo firman"),
  not_yet_valid: tr("It is not valid yet", "Aún no es válido"),
  other_name: tr("It is for another name", "Es de otro nombre"),
  self_signed: tr("It is signed by itself", "Está firmado por sí mismo"),
  untrusted: tr("Pulso does not trust who signs it", "Pulso no confía en quien lo firma"),
  other: tr("It is not valid", "No es válido"),
};
/** Close enough to its end to say it beside the monitor. */
const SOON_DAYS = 14;
export const certificateNeedsLook = (c: MonitorCertificate) => !c.valid || (c.daysLeft !== null && c.daysLeft <= SOON_DAYS);
const daysText = (days: number) => counted(days, tr("day", "día"), tr("days", "días"));
/** "Valid, expires in 90 days", or why it is not valid. */
export const certificateText = (c: MonitorCertificate) => {
  if (c.problem !== null) return word(PROBLEMS, c.problem);
  if (c.daysLeft === null) return tr("Valid", "Válido");
  return tr(`Valid, expires in ${daysText(c.daysLeft)}`, `Válido, caduca en ${daysText(c.daysLeft)}`);
};
export const certificateDates = (c: MonitorCertificate) =>
  [
    c.validFrom !== null && c.validTo !== null
      ? tr(`From ${date(c.validFrom)} to ${date(c.validTo)}.`, `Del ${date(c.validFrom)} al ${date(c.validTo)}.`)
      : "",
    tr(
      `First seen ${date(c.since)}, last seen ${date(c.checkedAt)}.`,
      `Visto por primera vez el ${date(c.since)} y por última el ${date(c.checkedAt)}.`,
    ),
    c.redirects > 0 ? tr("It belongs to a host that a redirect leads to.", "Es de un host al que lleva una redirección.") : "",
  ]
    .filter(Boolean)
    .join(" ");

const STATES: Record<string, string> = {
  up: tr("up", "activo"),
  down: tr("down", "caído"),
  unknown: tr("unknown", "desconocido"),
};
export const changeText = (change: MonitorChange) => {
  if (change.kind === "state") {
    const [from, to] = [word(STATES, change.from ?? ""), word(STATES, change.to ?? "")];
    return tr(`From ${from} to ${to}`, `De ${from} a ${to}`);
  }
  if (change.kind === "target") {
    const fields = (change.fields ?? []).join(", ");
    return tr(`Asks for something else from here on (${fields})`, `Desde aquí consulta otra cosa (${fields})`);
  }
  if (change.kind === "interval") {
    const [from, to] = [intervalText(change.fromSeconds ?? 0), intervalText(change.toSeconds ?? 0)];
    return tr(`Checked ${to}, and not ${from}`, `Se comprueba ${to} y no ${from}`);
  }
  if (change.kind === "paused") return tr("Paused", "En pausa");
  return change.kind === "resumed" ? tr("Resumed", "Reanudado") : change.kind;
};
