// What monitors say, in words.
import type { CheckResult, Monitor, MonitorSettings } from "../../api.ts";
import { ms } from "../../format.ts";
import { tr } from "../../locale.ts";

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
