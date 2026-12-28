// Cleans what a reproduction keeps: logs, screens and steps of a real app may have personal data and secrets. These are
// the patterns of the diagnostic package (apps/server/src/issue-diagnostic-privacy.ts), and a test compares both.
//
// Patterns cannot recognize every secret or name, so whoever records it must still read it before sharing it.

const SECRET_KEY = /password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card/i;
const REDACTED = "[redacted]";

const ASCII_EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi;
const BEARER = /Bearer\s+[^\s"']+/gi;
const QUERY_SECRET = /([?&](?:token|key|password|secret|access_token|api_key)=)[^&\s"']+/gi;
const JWT = /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g;
/**
 * 13 to 19 digits, optionally grouped by spaces or dashes, that pass the Luhn check and look like a card.
 * UUIDs match first so their digit groups, such as Mach-O image UUIDs in native stacks, stay intact.
 */
const CARD = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b(?:\d[ -]?){12,18}\d\b/gi;
const WHOLE_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const luhn = (digits) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
};
const looksLikeCard = (match) => {
  const digits = match.replace(/[ -]/g, "");
  // Known card prefixes keep timestamps and other long numbers out.
  return /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|6(?:011|5\d\d)\d{12,15})$/.test(digits) && luhn(digits);
};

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
const isRandom = (s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && (s.match(/\d/g)?.length ?? 0) >= 4;
const LONG_NUMBER = /(?<![\w.])(?<!abs |virt )\d{9,}(?![\w.])/g;
/** An identifier that follows another segment of a path, as in /orders/1234. */
const PATH_ID = /(?<=\/[\w.-]{1,60})\/\d+(?=[/?#\s]|$)/g;
/** What stands for an identifier in a path. */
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

/** `key: value`, `key=value` and JSON, also inside a string and also when the end was cut off. */
const assignment = () => {
  const inside = `${SECRET_KEY.source}|${MORE_SECRETS}`;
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
const cleanPath = (path) =>
  path
    .split(/[?#;]/)[0]
    .split("/")
    .map((s) => (ID_SEGMENT.test(s) || /[@%]/.test(s) ? ":id" : s))
    .join("/");

const cleanUrl = (url) => {
  const [, scheme, , host, rest] = /^([^:]+:\/\/)([^/?#]*@)?([^/?#]*)([\s\S]*)$/.exec(url);
  const path = rest.split(/[?#;]/)[0].replace(/(?::\d+){1,2}$/, "");
  // Line and column of a frame, which come after the query in development bundles.
  const position = /\.\w+$/.test(path) ? (/(?::\d+){1,2}$/.exec(rest)?.[0] ?? "") : "";
  return `${scheme}${host}${cleanPath(path)}${position}`;
};

const ASSIGNED = assignment();
const scrub = (text) =>
  text
    .replace(ASCII_EMAIL, "[email]")
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(QUERY_SECRET, `$1${REDACTED}`)
    .replace(JWT, "[jwt]")
    .replace(CARD, (m) => (!WHOLE_UUID.test(m) && looksLikeCard(m) ? "[card]" : m));

/** Removes private keys, which take several lines, from a text of any length. */
export const withoutKeys = (text) => text.replace(PRIVATE_KEY, REDACTED);

/** Text without the personal data and secrets that a pattern can recognize. Only its first 32,000 characters. */
export const redact = (raw) =>
  scrub(
    withoutKeys(
      raw
        .slice(0, MAX_INPUT)
        .replace(/\p{Surrogate}/gu, "\ufffd")
        .replace(INVISIBLE, ""),
    )
      .replace(URL_LIKE, cleanUrl)
      .replace(EMAIL, "[email]"),
  )
    .replace(KNOWN_TOKENS, REDACTED)
    .replace(HEADER, `$1$2${REDACTED}`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(ASSIGNED, `$1${REDACTED}`)
    .replace(QUERY, `$1${REDACTED}`)
    .replace(HOME, "$1[user]")
    .replace(PHONE, "[phone]")
    .replace(IPV6, "[ip]")
    .replace(IPV4, "[ip]")
    .replace(LONG_ID, "[id]")
    .replace(RANDOM, (s) => (isRandom(s) ? "[id]" : s))
    .replace(LONG_NUMBER, "[number]")
    .replace(PATH_ID, "/:id");

/** Whether a word names something whose value is always hidden, such as `password` or `card_number`. */
export const isSensitive = (word) => SECRET_KEY.test(word) || new RegExp(MORE_SECRETS, "i").test(word) || PERSONAL_KEY.test(word);

/** Where a cleaned text stops being literal: its markers, or where it was cut. */
export const GAPS = new RegExp(`${MARKER}|:id\\b|…$`, "g");
