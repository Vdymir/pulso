// What stays of the text of a log. A text is free: people write emails, tokens, SQL and addresses in it, and nothing says
// which part is what. So it is cut to one short line first, which also bounds the work, and only then cleaned:
//
// - `message` keeps the line without what looks like a secret, an address or personal data.
// - `template` also drops what changes from one log to the next: numbers, IDs, values and quoted texts.
//
// Neither can recognize everything. A name in the middle of a sentence looks like any other word.
import { isIPv4, isIPv6 } from "node:net";
import { SECRET_KEY, scrubText } from "./privacy.ts";

export const TEXT_LIMITS = {
  /** Characters that are cleaned. More are never looked at. */
  read: 1_000,
  /** Characters that are stored. */
  message: 500,
  template: 300,
} as const;

/** The key and value that JSON or logfmt loggers use for the text itself. */
const LOGFMT = /(?:^|\s)(?:msg|message)="((?:[^"\\]|\\.)*)"/;
const fromStructure = (text: string): string | null => {
  if (/^[{[]/.test(text)) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown> | null;
      const message = parsed?.message ?? parsed?.msg;
      return typeof message === "string" ? message : null;
    } catch {
      // "[worker] started" is a text, and "{" with half an object is not.
      return text.startsWith("{") ? null : text;
    }
  }
  return /^[\w.]+=/.test(text) ? (LOGFMT.exec(text)?.[1] ?? text) : text;
};

// eslint-disable-next-line no-control-regex -- the colors of a terminal
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const HIDDEN = /\p{Cf}+/gu;
const CONTROL = /[\s\p{Cc}\p{Zl}\p{Zp}]+/gu;
/** Where a stack trace begins, when it goes in the same line. */
const STACK = /\bTraceback \(most recent|\s(?:at\s\S{1,200}\s?\(|File ")/;

/** The first line, without a stack, in at most `read` characters. A word that the cut would break goes whole. */
const lineOf = (raw: string): string | null => {
  const found = fromStructure(raw.trimStart());
  if (found === null) return null;
  const first = found.trimStart().split(/[\r\n\u2028\u2029]|\\n/, 1)[0]!;
  let line = first.slice(0, TEXT_LIMITS.read + 1);
  if (line.length > TEXT_LIMITS.read) line = line.slice(0, Math.max(0, line.search(/\s\S*$/)));
  line = line.replace(ANSI, "").replace(HIDDEN, "").replace(CONTROL, " ");
  const stack = STACK.exec(line);
  return (stack ? line.slice(0, stack.index) : line).trim() || null;
};

// ───────── What has a shape of its own ─────────

const STATEMENT =
  /\b(select)\s.{1,200}?\sfrom\s|\b(insert|replace|merge)\sinto\s|\b(delete)\sfrom\s|\b(update)\s\S{1,80}\sset\s/i;
const TABLE = /\b(?:from|into|update)\s[`"[]?([\w$]{1,60}(?:\.[\w$]{1,60}){0,2})/i;
/** From the statement on, only its verb and its table. A sentence such as "select a plan from the list" is not one. */
const withoutSql = (text: string) => {
  const found = STATEMENT.exec(text);
  if (!found) return text;
  const statement = text.slice(found.index);
  if (!/[=*'"`;()?$]|\b(?:where|values)\b/i.test(statement)) return text;
  const verb = found.slice(1).find(Boolean)!.toUpperCase();
  return `${text.slice(0, found.index)}${[verb, TABLE.exec(statement)?.[1], "[sql]"].filter(Boolean).join(" ")}`;
};

const URL_LIKE = /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s"'<>`]+)/gi;
/** Without its credentials, query nor fragment. A `data:` or any other odd one loses all but its scheme. */
const withoutUrlSecrets = (text: string) =>
  text.replace(URL_LIKE, (_, scheme: string, rest: string) => {
    const [address] = rest.split(/[?#]/, 1);
    const slash = address!.indexOf("/");
    const [authority, path] = slash < 0 ? [address!, ""] : [address!.slice(0, slash), address!.slice(slash)];
    return `${scheme}://${authority.slice(authority.lastIndexOf("@") + 1)}${path}`;
  });

const IPV6 = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:[0-9a-f]{1,4}|\d{1,3}(?:\.\d{1,3}){3})?(?![\w:])/gi;
const PHONE = /\+\d[\d ().-]{6,18}\d/g;
const HOME = /(\/(?:home|Users)\/|\\Users\\)[^\s/\\"']+/g;
const KNOWN_TOKEN = /^(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|otlp|adm|AKIA|ASIA|AIza|ya29|npm|shpat)[-_]?[\w.-]{12,}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Long, with letters and digits mixed, as keys, session IDs and hashes are. */
const isToken = (word: string) =>
  KNOWN_TOKEN.test(word) || (word.length >= 20 && /\d/.test(word) && /[a-z]/i.test(word) && /^[\w+/=~.-]+$/.test(word));

// ───────── Word by word ─────────

/** Marks of what was removed, words, spaces and the rest one by one. */
const PIECES = /\[(?:redacted|email|jwt|card|sql|ip|phone|token)\]|[^\s"'`=:,;()[\]{}<>|&]+|\s+|[^]/gu;
const MARK = /^\[\w+\]$/;
const isWord = (piece: string | undefined): boolean => piece !== undefined && /[^\s"'`=:,;()[\]{}<>|&]/.test(piece[0]!);
const isQuote = (piece: string | undefined): boolean => piece === '"' || piece === "'" || piece === "`";

/** What usually goes before a name, in a template. */
const PERSON = new Set(
  (
    "user username userid user_id user-id login account accountid account_id customer customerid customer_id client client_id " +
    "member patient contact name firstname first_name lastname last_name fullname full_name address street owner recipient"
  ).split(" "),
);
/** After one of those words, these say something about it and are not its name. */
const PLAIN = new Set(
  (
    "a an and are as at be been but by can cannot could did does due exceeded exists expired failed for from had has have id in " +
    "into invalid is it locked logged login missing must name named no not of on or service agent error request session input " +
    "data table already deleted created updated disabled blocked rejected should than that the then timed to unknown until " +
    "was were when while will with without would"
  ).split(" "),
);
/** Words with digits that name a technology, and not one thing. */
const TECHNOLOGY =
  /^(?:utf-?(?:8|16)|sha-?(?:1|256|512)|md5|ipv[46]|http\/?[123](?:\.[01])?|h2|oauth2?|s3|ec2|k8s|x86(?:_64)?|arm64|base64|log4j2?|p(?:50|95|99))$/i;
const NUMBER = /^[-+#~]?\p{Nd}[\p{Nd}.,_/%-]*[a-zµ]{0,3}$/iu;
const STATUS_KEY = /^(?:status|code|http|statuscode|status_code)$/i;

const cleanWords = (text: string, template: boolean, hidden: readonly string[]) => {
  const pieces: string[] = text.match(PIECES) ?? [];
  const isHidden = (word: string) => {
    const key = word.toLowerCase();
    return hidden.some((h) => key.includes(h));
  };
  let out = "";
  /** The last word, for the status of an answer. */
  let before = "";
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (MARK.test(piece)) {
      out += piece;
      continue;
    }
    if (isQuote(piece)) {
      // The one of "can't" and "user's" is between two letters.
      if (!template || (piece === "'" && isWord(pieces[i - 1]))) {
        out += piece;
        continue;
      }
      const end = pieces.indexOf(piece, i + 1);
      out += "[text]";
      i = end < 0 ? pieces.length : end;
      continue;
    }
    if (!isWord(piece)) {
      out += piece;
      continue;
    }

    const secret = SECRET_KEY.test(piece);
    const named = !secret && (isHidden(piece) || (template && PERSON.has(piece.toLowerCase())));
    // What comes next: a separator, or a value right after a space.
    let at = i + 1;
    if (isQuote(pieces[at])) at++;
    if (pieces[at]?.trim() === "") at++;
    const separated = pieces[at] === "=" || pieces[at] === ":";
    if (separated) {
      at++;
      if (pieces[at] === ">" || pieces[at] === "=") at++;
      if (pieces[at]?.trim() === "") at++;
    }
    const assigned = template && pieces[i + 1] === "=";
    if (separated && (secret || named || assigned) && at < pieces.length) {
      const mark = assigned && !secret && !named ? "[value]" : "[redacted]";
      out += `${piece}${pieces.slice(i + 1, at).join("")}${mark}`;
      const status = STATUS_KEY.test(piece) && /^[1-5]\d\d$/.test(pieces[at]!);
      if (status && !secret && !named) out = `${out.slice(0, -mark.length)}${pieces[at]}`;
      // Those headers have several parts, and a list or an object has no end that can be trusted.
      if (/authorization|cookie/i.test(piece) || /^[[{(]$/.test(pieces[at]!)) return out;
      if (isQuote(pieces[at])) {
        const end = pieces.indexOf(pieces[at]!, at + 1);
        i = end < 0 ? pieces.length : end;
      } else if (named) {
        // A name or an address has several words.
        while (at < pieces.length && !/^[,;|]$/.test(pieces[at]!)) at++;
        i = at - 1;
      } else {
        while (at < pieces.length && pieces[at]!.trim() !== "") at++;
        i = at - 1;
      }
      continue;
    }
    if (!separated && (secret || named)) {
      // "password is hunter2", and "user ana" but not "user not found".
      let next = pieces[i + 1]?.trim() === "" ? i + 2 : pieces.length;
      const is = /^(?:is|was)$/i.test(pieces[next] ?? "");
      if (is && pieces[next + 1]?.trim() === "") next += 2;
      const value = pieces[next];
      const says = value !== undefined && isWord(value) && !MARK.test(value);
      if (says && (secret ? is || /\p{Nd}/u.test(value) : !PLAIN.has(value.toLowerCase()))) {
        out += `${piece}${pieces.slice(i + 1, next).join("")}[redacted]`;
        i = next;
        before = "";
        continue;
      }
    }
    out += cleanWord(piece, template, before);
    before = piece;
  }
  return out;
};

const cleanWord = (word: string, template: boolean, before: string): string => {
  const bare = word.replace(/[.!?]+$/, "");
  const end = word.slice(bare.length);
  if (isIPv4(bare)) return `[ip]${end}`;
  if (word.includes("/") && !NUMBER.test(word))
    return word
      .split("/")
      .map((part) => cleanPart(part, template, ""))
      .join("/");
  return cleanPart(bare, template, before) + end;
};
const cleanPart = (word: string, template: boolean, before: string): string => {
  if (isToken(word) && !UUID.test(word)) return "[token]";
  if (!template || !/[\p{Nd}@%]/u.test(word) || TECHNOLOGY.test(word)) return word;
  if (STATUS_KEY.test(before) && /^[1-5]\d\d$/.test(word)) return word;
  return NUMBER.test(word) && !UUID.test(word) ? "[n]" : "[id]";
};

export interface Cleaned {
  /** Null when there was no text, or only a structure without a message. */
  readonly template: string | null;
  /** Null when nobody asked for it. */
  readonly message: string | null;
}

/** `hidden` are the extra names that the app chose to redact, in lower case. */
export const cleanLogText = (raw: string, message: boolean, hidden: readonly string[]): Cleaned => {
  const line = lineOf(raw);
  if (line === null) return { template: null, message: null };
  const safe = scrubText(withoutUrlSecrets(withoutSql(line)))
    .replace(IPV6, (m) => (isIPv6(m) && m.length > 2 ? "[ip]" : m))
    .replace(PHONE, "[phone]")
    .replace(HOME, "$1[id]");
  const kept = (template: boolean) => cleanWords(safe, template, hidden).replace(/ {2,}/g, " ").trim();
  return {
    template: kept(true).slice(0, TEXT_LIMITS.template),
    message: message ? kept(false).slice(0, TEXT_LIMITS.message) : null,
  };
};
