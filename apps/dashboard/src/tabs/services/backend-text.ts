// What people ask about the traces of the backends, as the address of the page, and what the server says, in words.
import type { BackendOperation, BackendTelemetry, JoinedBackendSpan, ServiceIncident } from "../../api.ts";
import { int } from "../../format.ts";
import { tr } from "../../locale.ts";

export const HOURS = [1, 24, 168] as const;
export interface Filters {
  environment: string;
  service: string;
  operation: string;
  minMs: string;
  errors: boolean;
  sort: "recent" | "slow";
  /** The last ones, unless there are fixed times. */
  hours: number;
  from: number | null;
  to: number | null;
  /** The one that is open. */
  trace: string;
}
const NONE: Filters = {
  environment: "",
  service: "",
  operation: "",
  minMs: "",
  errors: false,
  sort: "recent",
  hours: 24,
  from: null,
  to: null,
  trace: "",
};

export const readFilters = (query: string): Filters => {
  const q = new URLSearchParams(query);
  const time = (key: string) => (/^\d{1,16}$/.test(q.get(key) ?? "") ? Number(q.get(key)) : null);
  const hours = Number(q.get("hours"));
  return {
    environment: q.get("environment") ?? "",
    service: q.get("service") ?? "",
    operation: q.get("operation") ?? "",
    minMs: q.get("minMs") ?? "",
    errors: q.get("errors") === "1",
    sort: q.get("sort") === "slow" ? "slow" : "recent",
    hours: HOURS.some((h) => h === hours) ? hours : NONE.hours,
    from: time("from"),
    to: time("to"),
    trace: /^[0-9a-f]{32}$/.test(q.get("trace") ?? "") ? q.get("trace")! : "",
  };
};
const write = (filters: Filters, keys: readonly (keyof Filters)[]) => {
  const q = new URLSearchParams();
  for (const key of keys) {
    const value = filters[key];
    if (value !== NONE[key]) q.set(key, value === true ? "1" : String(value));
  }
  return q;
};
const SOURCE = ["environment", "service"] as const;
const ALL = [...SOURCE, "operation", "minMs", "errors", "sort", "hours", "from", "to", "trace"] as const;

/** The address of the page with those filters. They are one part of the path, so that their slashes do not cut it. */
export const tracesLink = (appId: string, filters: Partial<Filters> = {}) => {
  const query = write({ ...NONE, ...filters }, ALL).toString();
  return `#/apps/${encodeURIComponent(appId)}/services/traces${query && `/${encodeURIComponent(query)}`}`;
};

/** One trace, with the request of the app and what the backends did. */
export const traceLink = (appId: string, traceId: string) => tracesLink(appId, { trace: traceId });

/** What is before and after an incident may explain it. */
export const AROUND_MS = 5 * 60_000;
export const incidentTraces = (appId: string, { environment, service, startedAt, endedAt }: ServiceIncident) =>
  tracesLink(appId, {
    environment,
    service,
    from: startedAt - AROUND_MS,
    ...(endedAt === null ? {} : { to: endedAt + AROUND_MS }),
  });

/** What to ask the server. `now` is when somebody asked, so that the same question has the same address. */
export const questions = (filters: Filters, now: number) => {
  const period = {
    from: filters.from ?? (filters.to ?? now) - filters.hours * 3_600_000,
    ...(filters.to === null ? {} : { to: filters.to }),
  };
  const timed = { ...filters, ...period };
  return {
    traces: `backend-traces?${write(
      timed,
      ALL.filter((key) => key !== "hours" && key !== "trace"),
    ).toString()}`,
    operations: `backend-operations?${write(timed, [...SOURCE, "from", "to"]).toString()}`,
  };
};

const word = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key]! : key);
/** Of the requests, whatever they bring. */
export const SHARED_PROBLEMS: Record<string, string> = {
  unsupported: tr("requests in another format or compression", "peticiones en otro formato o compresión"),
  too_large: tr("requests that were too large", "peticiones demasiado grandes"),
  timeout: tr("requests that took too long to arrive", "peticiones que tardaron demasiado en llegar"),
  malformed: tr("requests that could not be read", "peticiones que no se pudieron leer"),
  busy: tr("requests that found the server busy", "peticiones que encontraron el servidor ocupado"),
  failed: tr("requests that could not be stored", "peticiones que no se pudieron guardar"),
  disk_full: tr(
    "requests that the disk had no room for, which backends send again",
    "peticiones que no cabían en el disco, y que los backends envían de nuevo",
  ),
  unavailable: tr(
    "requests while the file could not be used, which backends send again",
    "peticiones mientras no se podía usar el archivo, y que los backends envían de nuevo",
  ),
};
const PROBLEMS: Record<string, string> = {
  ...SHARED_PROBLEMS,
  invalid_id: tr("spans without valid IDs", "spans sin identificadores válidos"),
  invalid_time: tr("spans whose times are not valid", "spans con tiempos no válidos"),
  too_old: tr("spans older than what is kept", "spans más antiguos que lo que se conserva"),
  in_future: tr("spans from the future: check the clock", "spans del futuro: revisa el reloj"),
  no_service: tr("spans without service.name", "spans sin service.name"),
  invalid_service: tr("spans whose service.name is not valid", "spans con un service.name no válido"),
  other_service: tr("spans of another service than the credential", "spans de otro servicio que el de la credencial"),
  other_environment: tr("spans of another environment than the credential", "spans de otro entorno que el de la credencial"),
  too_many_services: tr("spans of more services than an app may have", "spans de más servicios de los que admite una app"),
  too_many_spans: tr("spans over what a request may have", "spans por encima de lo que admite una petición"),
  storage_full: tr("spans that had no space", "spans para los que no quedaba espacio"),
  rate_limited: tr("requests over the limit of spans", "peticiones por encima del límite de spans"),
};
/** Why nothing is stored or read, before any other state. Null when the file is fine. */
export const fileState = ({ telemetry }: Pick<BackendTelemetry, "telemetry">) =>
  telemetry?.problem && telemetry.problem !== "moving"
    ? tr(
        "The file of the traces and logs cannot be used now, so nothing is stored. An admin can see why in Security, System.",
        "El archivo de las trazas y los registros no se puede usar ahora, así que no se guarda nada. Un administrador puede ver el motivo en Seguridad, Sistema.",
      )
    : null;
export const movingText = ({ telemetry }: Pick<BackendTelemetry, "telemetry">) =>
  telemetry && telemetry.moving !== null
    ? tr(
        "An update is moving the traces and logs to their own file. Until it ends, some may be missing here.",
        "Una actualización está moviendo las trazas y los registros a su propio archivo. Hasta que termine, pueden faltar algunos aquí.",
      )
    : null;
type Problems = Pick<BackendTelemetry["week"], "rejected" | "refused">;
/** "40 spans of another environment than the credential", the most common first. */
export const problemsWith = (words: Record<string, string>, { rejected, refused }: Problems) =>
  [...Object.entries(rejected), ...Object.entries(refused)]
    .sort(([, a], [, b]) => b - a)
    .map(([reason, n]) => `${int(n)} ${word(words, reason)}`);
export const problemsOf = (week: Problems) => problemsWith(PROBLEMS, week);

export const megabytes = (bytes: number) => `${int(Math.ceil(bytes / 1_000_000))} MB`;

const KINDS: Record<string, string> = {
  internal: tr("internal", "interna"),
  server: tr("request", "petición"),
  client: tr("call", "llamada"),
  producer: tr("sends a message", "envía un mensaje"),
  consumer: tr("takes a message", "recibe un mensaje"),
};
export const kindText = (kind: string) => word(KINDS, kind);

/** How many there were. Of a sample only the ones that arrived are certain. */
export const countText = ({ received, estimated, sampling }: BackendOperation) =>
  sampling === "sampled" && estimated !== null
    ? tr(`about ${int(estimated)}, from ${int(received)}`, `unas ${int(estimated)}, a partir de ${int(received)}`)
    : sampling === "none"
      ? int(received)
      : tr(`${int(received)} arrived`, `llegaron ${int(received)}`);

/** Says what a span did with the little that is kept of it. */
export const spanDetail = ({ attrs, service, kind }: Pick<JoinedBackendSpan, "attrs" | "service" | "kind">) => {
  const has = (key: string) => (attrs[key] === undefined ? "" : String(attrs[key]));
  const status = has("http.response.status_code") || has("rpc.response.status_code");
  const where = has("server.address") && `${has("server.address")}${has("server.port") && `:${has("server.port")}`}`;
  return [
    service,
    kindText(kind),
    has("db.system.name") || has("messaging.system") || has("rpc.system.name"),
    [has("http.request.method"), has("http.route") || has("url.template")].filter(Boolean).join(" "),
    where,
    status && `→ ${status}`,
    // Often the same status again.
    has("error.type") !== status && has("error.type"),
  ]
    .filter(Boolean)
    .join(", ");
};
