// Cleans what goes into a diagnostic package. It leaves Pulso, maybe for an agent of somebody else, so it is stricter
// than the scrubbing at ingest, and works the same when an app has that turned off.
//
// Patterns cannot recognize every secret or name. That is why the package also takes only known fields.
import { type DB, parse } from "./db.ts";
import { scrubText, SECRET_KEY } from "./privacy.ts";

/** Longer text is cut before any pattern runs, so their cost has a limit. */
const MAX_INPUT = 32_000;

const MARKER = String.raw`\[(?:redacted|email|jwt|card|phone|ip|id|number|user)\]`;

/** Control characters except tab and line feed, and the invisible ones that hide text from people or from patterns. */
const INVISIBLE =
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|\p{Default_Ignorable_Code_Point}/gu;

const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g;
/** Also with letters outside ASCII, or with the @ encoded. */
const EMAIL = /[\p{L}\p{N}_.+%-]{1,64}(?:@|%40)[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,5}\.\p{L}{2,24}/giu;
const URL_LIKE = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>`\\)]+/gi;
const HEADER = /\b((?:proxy-)?authorization|(?:set-)?cookie)(["']?\s{0,3}[:=](?!\s*\[redacted\])\s*)[^\n]+/gi;
const AUTH_SCHEME = /\b(Basic|Digest|Token|ApiKey)\s+[A-Za-z0-9+/=_.-]{8,}/g;
const QUERY = /([?&][\w.%[\]-]{1,60}=)[^&\s"'#)]+/g;
const KNOWN_TOKENS =
  /\b(?:[spr]k_(?:live|test)_\w{8,}|sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeprs]-[\w-]{8,}|A[KS]IA[0-9A-Z]{12,}|AIza[\w-]{30,}|ya29\.[\w.-]{20,}|npm_\w{20,}|(?:pat|adm|pk|whsec)_[\w-]{16,})/g;
const HOME = /((?:\/(?:Users|home)\/)|(?:[A-Za-z]:[\\/]{1,4}(?:Users|Documents and Settings)[\\/]{1,4}))[^\\/\n:"'()]{1,64}/g;
const PHONE = /\+\d[\d ().-]{7,18}\d|\(\d{3}\) ?\d{3}[-. ]\d{4}\b|(?<![\d.-])\d{3}[-. ]\d{3}[-. ]\d{3,4}(?![\d.-])/g;
const OCTET = "(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)";
const IPV4 = new RegExp(String.raw`(?<![\d.])(?:${OCTET}\.){3}${OCTET}(?!\.?\d)`, "g");
const IPV6 =
  /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){1,5}::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,4})?)(?![\w:])/gi;
const UUID_SOURCE = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
/** Native frames name the build of their image in braces, and Dart traces after `build_id`. Those are not personal. */
const LONG_ID = new RegExp(String.raw`(?<![\w{])(?<!build_id: ')(?:${UUID_SOURCE}|[0-9a-f]{24,})(?!\w)`, "gi");
/** Mangled C++ and Swift names look random too. */
const RANDOM = /(?<![\w$-])(?!_Z|_?\$[sS]|_T)[\w-]{32,}/g;
const isRandom = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && (s.match(/\d/g)?.length ?? 0) >= 4;
const LONG_NUMBER = /(?<![\w.])(?<!abs |virt )\d{9,}(?![\w.])/g;
/** An identifier that follows another segment of a path, as in /orders/1234. */
const PATH_ID = /(?<=\/[\w.-]{1,60})\/\d+(?=[/?#\s]|$)/g;
/** The same as `normalizeUrl` of the JavaScript SDK, for clients that did not do it. */
const ID_SEGMENT = new RegExp(`^(?:\\d+|${MARKER}|${UUID_SOURCE}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$`, "i");

/** Keys whose value is always replaced when text or data has them, beside those of `SECRET_KEY`. */
const MORE_SECRETS = "passphrase|credential|private[_-]?key|access[_-]?key|session[_-]?key|signature|card[_-]?number";
/** Complete names, since inside others they mean nothing: "lat" is in "platform". */
const PERSONAL =
  "pwd|pin|otp|cvv|cvc|auth|(?:(?:user|customer|home|shipping|billing)[_-]?)?(?:address|street|city|zip(?:[_-]?code)?|post(?:al)?[_-]?code)" +
  "|user(?:[_-]?(?:name|id))?|customer(?:[_-]?(?:name|id))?|account[_-]?id|login|surname|nombre|apellidos?|direcci[oó]n" +
  "|(?:nick|display|first|last|full|given|family)[_-]?name|birth[_-]?(?:day|date)|date[_-]?of[_-]?birth|dob|ssn|dni|nif|passport|iban" +
  "|lat(?:itude)?|lng|lon(?:gitude)?|ip(?:[_-]?address)?|(?:session|device|push|anonymous)[_-]?id|idf[av]|gaid|imei";
const PERSONAL_KEY = new RegExp(`^(?:${PERSONAL})$`, "i");
const NAME_KEY = /name|nombre/i;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `key: value`, `key=value` and JSON, also inside a string and also when the end was cut off. */
const assignment = (extraKeys: readonly string[]) => {
  const inside = [SECRET_KEY.source, MORE_SECRETS, ...extraKeys.map(escapeRegExp)].join("|");
  const key = `(?<![\\w-])(?:[\\w-]{0,40}?(?:${inside})[\\w-]{0,40}|(?:[\\w-]{0,30}[_-])?(?:${PERSONAL}))`;
  const value = [
    String.raw`\\+["'][\s\S]*?(?:\\+["']|$)`,
    String.raw`"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)`,
    String.raw`'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)`,
    String.raw`[[{][^\n]*`,
    "[^,;&\"'`)}\\]\\n]+",
  ].join("|");
  // Right after the sign: after the spaces, the pattern could take one less and see a space there.
  const known = String.raw`(?!\s*(?:(?:undefined|null|true|false)(?![\w-])|${MARKER}))`;
  return new RegExp(`(${key}(?:\\\\*["'])?\\s{0,3}(?:=>|[:=])${known}\\s*)(?:${value})`, "giu");
};

/** Path without query, fragment or parameters, and with `:id` in place of what identifies something. */
const cleanPath = (path: string) =>
  path
    .split(/[?#;]/)[0]!
    .split("/")
    .map((s) => (ID_SEGMENT.test(s) || /[@%]/.test(s) ? ":id" : s))
    .join("/");

const cleanUrl = (url: string) => {
  const [, scheme, , host, rest] = /^([^:]+:\/\/)([^/?#]*@)?([^/?#]*)([\s\S]*)$/.exec(url)!;
  const path = rest!.split(/[?#;]/)[0]!.replace(/(?::\d+){1,2}$/, "");
  // Line and column of a frame, which come after the query in development bundles.
  const position = /\.\w+$/.test(path) ? (/(?::\d+){1,2}$/.exec(rest!)?.[0] ?? "") : "";
  return `${scheme}${host}${cleanPath(path)}${position}`;
};

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export interface CleanerOptions {
  /** Extra keys that the app redacts (see privacy.ts). */
  extraKeys?: readonly string[];
  /** What identifies the person of the occurrence, to be removed wherever it appears. */
  person?: readonly string[];
}

export const createCleaner = ({ extraKeys = [], person = [] }: CleanerOptions = {}) => {
  const assigned = assignment(extraKeys);
  const values = [...new Set(person.map((v) => v.trim()).filter((v) => v.length >= 4))].sort((a, b) => b.length - a.length);
  const personal = values.length
    ? new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${values.map(escapeRegExp).join("|")})(?![\p{L}\p{N}])`, "giu")
    : null;

  const secrets = (raw: string) => {
    const visible = raw
      .slice(0, MAX_INPUT)
      .replace(/\p{Surrogate}/gu, "\ufffd")
      .replace(INVISIBLE, "");
    const anonymous = personal ? visible.replace(personal, "[user]") : visible;
    return scrubText(anonymous.replace(PRIVATE_KEY, "[redacted]").replace(URL_LIKE, cleanUrl).replace(EMAIL, "[email]")).replace(
      KNOWN_TOKENS,
      "[redacted]",
    );
  };

  const everything = (raw: string) =>
    secrets(raw)
      .replace(HEADER, "$1$2[redacted]")
      .replace(AUTH_SCHEME, "$1 [redacted]")
      .replace(assigned, "$1[redacted]")
      .replace(QUERY, "$1[redacted]")
      .replace(HOME, "$1[user]")
      .replace(PHONE, "[phone]")
      .replace(IPV6, "[ip]")
      .replace(IPV4, "[ip]")
      .replace(LONG_ID, "[id]")
      .replace(RANDOM, (s) => (isRandom(s) ? "[id]" : s))
      .replace(LONG_NUMBER, "[number]");

  /** Free text that somebody wrote or a program put together. */
  const text = (raw: unknown, max: number) =>
    typeof raw === "string" ? clip(everything(raw).replace(PATH_ID, "/:id"), max) : "";

  /** A stack trace, with whole lines. `cut` says whether some are missing. */
  const stack = (raw: string, max: number) => {
    const clean = everything(raw);
    if (clean.length <= max) return { text: clean, cut: raw.length > MAX_INPUT };
    const start = clean.slice(0, max);
    return { text: start.slice(0, Math.max(start.lastIndexOf("\n"), 0) || max), cut: true };
  };

  /** A version, release or other identifier that has to stay whole to be looked up. Null when there is none. */
  const identifier = (raw: unknown, max = 80) => (typeof raw === "string" && raw !== "" ? clip(secrets(raw), max) : null);

  const path = (raw: unknown) => (typeof raw === "string" ? text(cleanPath(raw), 200) : null);

  const host = (raw: unknown) => {
    if (typeof raw !== "string") return null;
    const name = raw.split("@").at(-1)!.toLowerCase();
    if (!/^[a-z0-9.-]{1,190}(?::\d{1,5})?$/.test(name)) return null;
    return text(name, 200);
  };

  /** The allowed keys of a record that hold a plain value, and how many other keys it had. */
  const pick = (record: unknown, allowed: ReadonlySet<string>) => {
    const kept: Record<string, string | number | boolean> = {};
    let omitted = 0;
    if (!record || typeof record !== "object" || Array.isArray(record)) return { kept, omitted };
    for (const [key, value] of Object.entries(record)) {
      if (value === null || value === undefined) continue;
      const plain = typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
      if (!allowed.has(key) || !plain || extraKeys.some((k) => key.toLowerCase().includes(k.toLowerCase()))) omitted++;
      else kept[key] = typeof value === "string" ? text(value, 200) : (value as number | boolean);
    }
    return { kept, omitted };
  };

  return { text, stack, identifier, path, host, pick };
};
export type Cleaner = ReturnType<typeof createCleaner>;

/** Strings under personal keys of the traits of a user, however nested. */
const personalTraits = (value: unknown, key = "", depth = 0): string[] => {
  if (depth > 6) return [];
  if (typeof value === "string")
    return !value.startsWith("[") && (PERSONAL_KEY.test(key) || SECRET_KEY.test(key) || NAME_KEY.test(key))
      ? [value, ...(NAME_KEY.test(key) ? value.split(/\s+/) : [])]
      : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => personalTraits(v, Array.isArray(value) ? key : k, depth + 1));
};

/** Everything Pulso knows that identifies the person of an error: IDs, linked IDs and personal traits. */
export const personOf = (db: DB, appId: string, userKey: string | null, sessionId: string | null): string[] => {
  const known = sessionId ? [sessionId] : [];
  if (!userKey) return known;
  known.push(userKey.replace(/^anon:/, ""));
  const column = (sql: string) => (db.prepare(sql).all(appId, userKey) as { value: string }[]).map((r) => r.value);
  known.push(
    ...column("SELECT anonymous_id value FROM identities WHERE app_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100"),
    ...column("SELECT rc_app_user_id value FROM rc_aliases WHERE app_id = ? AND user_key = ? ORDER BY updated_at DESC LIMIT 100"),
  );
  const user = db.prepare("SELECT traits FROM users WHERE app_id = ? AND user_id = ?").get(appId, userKey) as
    { traits: string | null } | undefined;
  return [...known, ...personalTraits(parse(user?.traits)).slice(0, 200)];
};
