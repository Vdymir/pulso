// What Pulso keeps of the spans that backends send, and how it cleans it. Everything that is not here is dropped before it is
// stored: instrumentation adds SQL, URLs, addresses, headers and user IDs that nobody chose to send. Attribute names are
// the ones of the OpenTelemetry semantic conventions, with the older names that instrumentation still sends.
import { scrubText } from "./privacy.ts";
import type { Attributes, Value } from "./otlp-common.ts";
import type { Span } from "./otlp-traces.ts";

/** Reads an attribute, or answers undefined to drop it. */
type Clean = (value: Value) => string | number | undefined;

export const FIELD_LIMITS = { name: 200, text: 120, serviceName: 80, version: 80 } as const;

/** Line breaks, control characters and the ones that reorder text. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const plain = (text: string, max: number) =>
  text
    .slice(0, max * 2)
    .replace(INVISIBLE, " ")
    .trim()
    .slice(0, max);

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** A word or a part of a path that names one thing and not a kind of thing. */
const isIdentifier = (part: string) =>
  /^\d+$/.test(part) ||
  /\d{4}/.test(part) ||
  UUID.test(part) ||
  /[@%=]/.test(part) ||
  (/\d/.test(part) && (/^[0-9a-f-]{8,}$/i.test(part) || /^[\w-]{20,}$/.test(part)));

/** Without control characters nor the ones that reorder text, which would hide what a rule looks for. */
export const cleanName = (text: string) => path(text);

/** `GET /users/42?token=x` as `GET /users/:id`. */
const withoutIds = (text: string) =>
  text
    .replace(/[?#][^\s]*=[^\s]*/g, "")
    .split(/([\s/]+)/)
    .map((part) => (isIdentifier(part) ? ":id" : part))
    .join("");

const VERB = /\b(select|insert|update|delete|merge|replace|upsert|with|create|alter|drop|truncate|call|exec(?:ute)?)\b/i;
const TABLE = /\b(?:from|into|update|join|table|call)\s+[`"[]?([\w$]{1,60}(?:\.[\w$]{1,60}){0,2})/i;
/** Some instrumentation uses the whole statement as the name of a span. Only its verb and its table stay. */
const withoutSql = (text: string, database: boolean) => {
  const verb = VERB.exec(text)?.[1];
  if (!verb || !(/['"`=*();]/.test(text) || (database && text.split(/\s+/).length > 3))) return text;
  return [verb.toUpperCase(), TABLE.exec(text)?.[1]].filter(Boolean).join(" ");
};
const withoutQuotes = (text: string) => text.replace(/'[^']*'?|"[^"]*"?/g, "?");

/**
 * The same few names and routes come in every batch, and cleaning one costs more than storing its span. A text is always
 * cut before it is cleaned, so that its length bounds the work.
 */
const remembered = (clean: (text: string) => string, entries = 5_000) => {
  const known = new Map<string, string>();
  return (text: string) => {
    const before = known.get(text);
    if (before !== undefined) return before;
    const after = clean(text);
    if (known.size >= entries) known.clear();
    known.set(text, after);
    return after;
  };
};
const path = remembered((text) => scrubText(withoutIds(plain(text, FIELD_LIMITS.name))).slice(0, FIELD_LIMITS.name));
const nameOf = (database: boolean) =>
  remembered((text) => path(withoutQuotes(withoutSql(plain(text, FIELD_LIMITS.name), database))));
const [plainName, databaseName] = [nameOf(false), nameOf(true)];
const scrubbed = remembered((text) => scrubText(text));

/** A text that must look like what it should be. A sentence is never an error type or the name of a table. */
const word =
  (pattern: RegExp, otherwise?: string): Clean =>
  (value) => {
    const text = String(value);
    return text.length <= FIELD_LIMITS.text && pattern.test(text) ? scrubbed(text) : otherwise;
  };
const number =
  (min: number, max: number): Clean =>
  (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
  };
const errorType = word(/^(?!.*:\/\/)[\w.:*$<>/\\-]+$/, "_OTHER");
const route: Clean = (value) => path(String(value)) || undefined;

export interface Field {
  /** What the row stores, because the names are longer than most values. */
  readonly code: string;
  /** What the API answers, and the first name to look for. */
  readonly name: string;
  readonly older?: readonly string[];
  readonly clean: Clean;
  /** Only when the span calls something else. In the others it is the host that the client asked for. */
  readonly outgoing?: true;
}
const NAME = /^[\w.:$-]+$/;
export const FIELDS: readonly Field[] = [
  { code: "m", name: "http.request.method", older: ["http.method"], clean: word(/^[A-Z]{1,20}$/, "_OTHER") },
  { code: "r", name: "http.route", clean: route },
  { code: "u", name: "url.template", clean: route },
  { code: "s", name: "http.response.status_code", older: ["http.status_code"], clean: number(100, 599) },
  { code: "e", name: "error.type", older: ["exception.type"], clean: errorType },
  {
    code: "h",
    name: "server.address",
    older: ["net.peer.name", "peer.service"],
    clean: word(/^(?:[\w.-]+|\[?[0-9a-f:.]+\]?)$/i),
    outgoing: true,
  },
  { code: "p", name: "server.port", older: ["net.peer.port"], clean: number(1, 65_535), outgoing: true },
  { code: "d", name: "db.system.name", older: ["db.system"], clean: word(NAME) },
  { code: "o", name: "db.operation.name", older: ["db.operation"], clean: word(NAME) },
  { code: "c", name: "db.collection.name", older: ["db.sql.table", "db.mongodb.collection"], clean: word(NAME) },
  { code: "q", name: "messaging.system", clean: word(NAME) },
  { code: "k", name: "messaging.operation.type", older: ["messaging.operation"], clean: word(NAME) },
  { code: "t", name: "messaging.destination.name", clean: route },
  { code: "y", name: "rpc.system.name", older: ["rpc.system"], clean: word(NAME) },
  { code: "v", name: "rpc.service", clean: word(/^[\w.$/-]+$/) },
  { code: "w", name: "rpc.method", clean: word(/^[\w.$/-]+$/) },
  { code: "x", name: "rpc.response.status_code", older: ["rpc.grpc.status_code"], clean: word(NAME) },
];
export const ATTRIBUTES: ReadonlySet<string> = new Set(FIELDS.flatMap((f) => [f.name, ...(f.older ?? [])]));

/** The type of an error, from any signal. A sentence is not one. */
export const cleanErrorType = (value: Value) => String(errorType(value) ?? "");

const SERVICE = "service.name";
const VERSION = "service.version";
/** The current name and the one before it. */
const ENVIRONMENT = ["deployment.environment.name", "deployment.environment"] as const;
export const RESOURCE_ATTRIBUTES: ReadonlySet<string> = new Set([SERVICE, VERSION, ...ENVIRONMENT]);

/** What a resource says about itself. An empty text says nothing. */
export const readResource = (resource: Attributes) => {
  const text = (key: string, max: number) => {
    const value = resource.get(key);
    return value === undefined ? null : scrubbed(plain(String(value), max)) || null;
  };
  return {
    service: text(SERVICE, FIELD_LIMITS.serviceName),
    environment: text(ENVIRONMENT[0], FIELD_LIMITS.serviceName) ?? text(ENVIRONMENT[1], FIELD_LIMITS.serviceName),
    version: text(VERSION, FIELD_LIMITS.version),
  };
};

/** `hidden` are the extra names that the app chose to redact, which here drop the attribute. */
export const fieldsFor = (hidden: readonly string[]) =>
  FIELDS.filter((f) => !hidden.some((key) => f.name.toLowerCase().includes(key.toLowerCase())));

const CLIENT = 3;
const PRODUCER = 4;
export const cleanSpan = (span: Span, fields: readonly Field[]) => {
  const out: Record<string, string | number> = {};
  for (const { code, name, older = [], clean, outgoing } of span.attributes.size > 0 ? fields : []) {
    if (outgoing && span.kind !== CLIENT && span.kind !== PRODUCER) continue;
    const found = [name, ...older].find((key) => span.attributes.has(key));
    const value = found === undefined ? undefined : clean(span.attributes.get(found)!);
    if (value !== undefined) out[code] = value;
  }
  const name = (out.d === undefined ? plainName : databaseName)(span.name);
  return { name: name || "(unnamed)", attributes: Object.keys(out).length > 0 ? JSON.stringify(out) : null };
};

const NAMES = new Map(FIELDS.map((f) => [f.code, f.name]));
/** The stored attributes with their full names. */
export const readAttributes = (stored: Record<string, string | number> | null) =>
  Object.fromEntries(
    Object.entries(stored ?? {}).flatMap(([code, value]) => (NAMES.has(code) ? [[NAMES.get(code)!, value]] : [])),
  );

const DIGITS = 14;
/**
 * How many spans this one stands for, when the sampler that chose it says so in `tracestate` (`ot=th:…`), or null. A
 * threshold that the span itself does not pass is wrong, and says nothing.
 */
export const weightOf = (traceState: string, traceId: Uint8Array): number | null => {
  const ot = /(?:^|,)\s*ot=([^,]*)/.exec(traceState)?.[1];
  if (ot === undefined) return null;
  const threshold = /(?:^|;)th:([0-9a-f]{1,14})(?:;|$)/.exec(ot.trim())?.[1]?.padEnd(DIGITS, "0");
  if (threshold === undefined) return null;
  const randomness =
    /(?:^|;)rv:([0-9a-f]{14})(?:;|$)/.exec(ot.trim())?.[1] ?? Buffer.from(traceId).toString("hex").slice(-DIGITS);
  return randomness < threshold ? null : 1 / (1 - Number.parseInt(threshold, 16) / 2 ** 56);
};
