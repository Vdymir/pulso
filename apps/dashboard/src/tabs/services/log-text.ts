// What people ask about the logs of the backends, as the address of the page, and what the server says, in words.
import type { BackendLogTelemetry, LogLevel, LogText, ServiceIncident } from "../../api.ts";
import { int } from "../../format.ts";
import { tr } from "../../locale.ts";
import type { Urgency } from "../../level.tsx";
import { AROUND_MS, problemsWith, SHARED_PROBLEMS } from "./backend-text.ts";

/** Logs are kept for 3 days unless the operator chose another time. */
export const LOG_HOURS = [1, 24, 72] as const;
export const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const satisfies readonly LogLevel[];
export interface LogFilters {
  environment: string;
  service: string;
  level: string;
  text: string;
  trace: string;
  group: string;
  hours: number;
  from: number | null;
  to: number | null;
}
const NONE: LogFilters = {
  environment: "",
  service: "",
  level: "",
  text: "",
  trace: "",
  group: "",
  hours: 24,
  from: null,
  to: null,
};
const KEYS = Object.keys(NONE) as (keyof LogFilters)[];

export const readLogFilters = (query: string): LogFilters => {
  const q = new URLSearchParams(query);
  const time = (key: string) => (/^\d{1,15}$/.test(q.get(key) ?? "") ? Number(q.get(key)) : null);
  const like = (key: string, pattern: RegExp) => (pattern.test(q.get(key) ?? "") ? q.get(key)! : "");
  const hours = Number(q.get("hours"));
  return {
    environment: q.get("environment") ?? "",
    service: q.get("service") ?? "",
    level: LEVELS.find((level) => level === q.get("level")) ?? "",
    text: q.get("text") ?? "",
    trace: like("trace", /^[0-9a-f]{32}$/),
    group: like("group", /^\d{1,15}$/),
    hours: LOG_HOURS.some((h) => h === hours) ? hours : NONE.hours,
    from: time("from"),
    to: time("to"),
  };
};
const write = (filters: LogFilters, keys: readonly (keyof LogFilters)[]) =>
  new URLSearchParams(keys.filter((key) => filters[key] !== NONE[key]).map((key) => [key, String(filters[key])]));

/** The address of the page with those filters, which are one part of the path. */
export const logsLink = (appId: string, filters: Partial<LogFilters> = {}) => {
  const query = write({ ...NONE, ...filters }, KEYS).toString();
  return `#/apps/${encodeURIComponent(appId)}/services/logs${query && `/${encodeURIComponent(query)}`}`;
};
export const incidentLogs = (appId: string, { environment, service, startedAt, endedAt }: ServiceIncident) =>
  logsLink(appId, {
    environment,
    service,
    from: startedAt - AROUND_MS,
    ...(endedAt === null ? {} : { to: endedAt + AROUND_MS }),
  });

/** What to ask the server. `now` is when somebody asked. The logs of a trace are looked for in all the time that is kept. */
export const logQuestions = (filters: LogFilters, now: number) => {
  const fixed = filters.from !== null || filters.to !== null;
  const timed =
    filters.trace && !fixed ? filters : { ...filters, from: filters.from ?? (filters.to ?? now) - filters.hours * 3_600_000 };
  const search = write(
    timed,
    KEYS.filter((key) => key !== "hours"),
  ).toString();
  return {
    logs: `backend-logs${search && `?${search}`}`,
    /** Which messages there are, unless somebody already chose one, or one trace. */
    groups:
      filters.trace || filters.group
        ? null
        : `backend-log-groups?${write(timed, ["environment", "service", "level", "text", "from", "to"]).toString()}`,
  };
};

const LEVEL_NAMES: Record<LogLevel, string> = {
  trace: tr("Trace", "Traza"),
  debug: tr("Debug", "Depuración"),
  info: tr("Info", "Información"),
  warn: tr("Warning", "Aviso"),
  error: tr("Error", "Error"),
  fatal: tr("Fatal", "Fatal"),
};
const levelWord = (level: string) => (Object.hasOwn(LEVEL_NAMES, level) ? LEVEL_NAMES[level as LogLevel] : level);
export const levelName = (level: LogLevel) => LEVEL_NAMES[level];
export const atLeast = (level: LogLevel) =>
  level === "fatal" ? levelName(level) : tr(`${levelName(level)} and worse`, `${levelName(level)} o peor`);
export const urgencyOf = (level: LogLevel): Urgency =>
  level === "error" || level === "fatal" ? "act" : level === "warn" ? "watch" : "quiet";

export const TEXTS: Record<LogText, string> = {
  template: tr("Without its variable parts (recommended)", "Sin sus partes variables (recomendado)"),
  message: tr("The whole message, cleaned", "El mensaje entero, limpio"),
  none: tr("Nothing", "Nada"),
};
export const TEXT_HELP: Record<LogText, string> = {
  template: tr(
    "“Order 4512 failed” stays as “Order [n] failed”. Pulso also removes what it recognizes as secrets or personal data. A name inside a sentence may stay.",
    "«Falló el pedido 4512» queda como «Falló el pedido [n]». Pulso también quita lo que reconoce como secretos o datos personales. Un nombre dentro de una frase puede quedar.",
  ),
  message: tr(
    "Numbers, IDs and names stay, so messages may have personal data. Pulso removes only the secrets and the personal data that it recognizes, and it cannot recognize everything.",
    "Los números, los identificadores y los nombres se quedan, así que los mensajes pueden llevar datos personales. Pulso solo quita los secretos y los datos personales que reconoce, y no puede reconocerlo todo.",
  ),
  none: tr(
    "Only the level, the service, the logger, the type of the error, the times and the trace.",
    "Solo el nivel, el servicio, el logger, el tipo de error, las horas y la traza.",
  ),
};

const PROBLEMS: Record<string, string> = {
  ...SHARED_PROBLEMS,
  too_old: tr("logs older than what is kept", "registros más antiguos que lo que se conserva"),
  no_service: tr("logs without service.name", "registros sin service.name"),
  invalid_service: tr("logs whose service.name is not valid", "registros con un service.name no válido"),
  other_service: tr("logs of another service than the credential", "registros de otro servicio que el de la credencial"),
  other_environment: tr("logs of another environment than the credential", "registros de otro entorno que el de la credencial"),
  too_many_services: tr("logs of more services than an app may have", "registros de más servicios de los que admite una app"),
  too_many_logs: tr("logs over what a request may have", "registros por encima de lo que admite una petición"),
  storage_full: tr("logs that had no space", "registros para los que no quedaba espacio"),
  rate_limited: tr("requests over the limit of logs", "peticiones por encima del límite de registros"),
};
/** The same word is a log that was left out, and a request that has to come again. */
const REJECTED: Record<string, string> = {
  ...PROBLEMS,
  disk_full: tr(
    "logs under Error, because the disk had little room",
    "registros por debajo de Error, porque al disco le quedaba poco espacio",
  ),
};
export const logProblems = ({ rejected, refused }: BackendLogTelemetry["week"]) => [
  ...problemsWith(REJECTED, { rejected, refused: {} }),
  ...problemsWith(PROBLEMS, { rejected: {}, refused }),
];

/** "18,000 Info, 12 without a level", the most common first. */
export const filteredText = (filtered: Record<string, number>) =>
  Object.entries(filtered)
    .sort(([, a], [, b]) => b - a)
    .map(([level, n]) => `${int(n)} ${level === "unspecified" ? tr("without a level", "sin nivel") : levelWord(level)}`)
    .join(", ");
