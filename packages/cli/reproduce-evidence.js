// What a reproduction leaves behind: the log, the text of the error screen, a screenshot and the steps. Everything is
// untrusted, since the app and the people who use it write part of it, so it is cleaned, cut and never run.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { refuse } from "./checkout-source.js";
import { createCleaner } from "./ota-report.js";
import { GAPS, isSensitive, redact, withoutKeys } from "./reproduce-privacy.js";

const MAX_FILE_BYTES = 20_000_000;
const MAX_STEPS = 100;
const MAX_LINE = 500;
const EXCERPT = { before: 5, lines: 40, chars: 8_000 };
// eslint-disable-next-line no-control-regex -- terminals color with this character.
const COLOR = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const read = (path, tr) => {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
    throw refuse(tr(`${path} is not a file of up to 20 MB`, `${path} no es un archivo de hasta 20 MB`));
  return readFileSync(path);
};

/** Cleans text of the app or of the operator. `source` is the local folder of the code, which paths then leave out. */
export const createRedactor = (source) => {
  const environment = createCleaner(process.env);
  const line = (raw) => {
    const [indent] = /^ */.exec(raw);
    return indent + environment(clip(redact(raw.replaceAll(`${source}/`, "")), MAX_LINE));
  };
  return {
    /** One line. */
    text: (raw, max = MAX_LINE) => clip(line(raw).trim(), max),
    /** Some lines of a longer text. */
    lines: (raw) => {
      const clean = redact(raw.map(line).join("\n"));
      return { text: clip(clean, EXCERPT.chars), cut: clean.length > EXCERPT.chars };
    },
  };
};

/** The text of a file by lines, without colors or private keys. */
export const readText = (path, tr) => {
  const bytes = read(path, tr);
  const text = withoutKeys(bytes.toString("utf8").replace(COLOR, ""));
  return { sha256: sha256(bytes), bytes: bytes.length, lines: text.split(/\r?\n/) };
};

/** A screenshot cannot be cleaned, so only what identifies the file is kept. */
export const readScreenshot = (path, tr) => {
  const bytes = read(path, tr);
  const mediaType = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png" : null;
  if (!mediaType && bytes.subarray(0, 3).toString("hex") !== "ffd8ff")
    throw refuse(tr("The screenshot is not a PNG or JPEG image", "La captura no es una imagen PNG o JPEG"));
  return { sha256: sha256(bytes), bytes: bytes.length, mediaType: mediaType ?? "image/jpeg" };
};

/** Whether a line has a text that the server cleaned: its literal parts, in order. */
export const has = (line, cleaned) => {
  let at = 0;
  for (const part of cleaned.split(GAPS).filter((piece) => piece.trim() !== "")) {
    const found = line.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return at > 0;
};

/** The files and lines of code that a text names, as `src/cart.ts:9:34` or `cart.ts (9:34)`. */
const placesOf = (text) =>
  [...text.slice(0, 2_000).matchAll(/\(?([^\s@"',]+?\.[cm]?[jt]sx?)(?:\?[^\s:]*)?(?::| \()(\d+)/g)].map(([, path, line]) => ({
    path: path.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ""),
    line: Number(line),
  }));

/** The first frame of a stack that is a file of the commit, or null, for example when it was not symbolicated. */
export const frameOf = (stack, files) => {
  const lines = (stack ?? "").split("\n").slice(0, 30);
  for (const { path, line } of lines.flatMap(placesOf)) {
    if (path.includes("node_modules/")) continue;
    const parts = path.split("/").filter((part) => !["", ".", ".."].includes(part));
    // The build may have had it in another folder, such as the one of a CI job.
    const file = parts.map((_, i) => parts.slice(i).join("/")).find((candidate) => files.includes(candidate));
    if (file) return { file, line };
  }
  return null;
};

/** Whether a text names a frame. A path without its first folders counts when only one file of the commit ends like it. */
const isAt = (text, frame, files) =>
  placesOf(text).some(({ path, line }) => {
    if (line !== frame.line) return false;
    if (path === frame.file || path.endsWith(`/${frame.file}`)) return true;
    return frame.file.endsWith(`/${path}`) && files.filter((file) => `/${file}`.endsWith(`/${path}`)).length === 1;
  });

/**
 * Looks in the log and in the error screen for the error of the diagnostic: its type with its message, and the line of
 * code where it happened. A log in development has no stack, which is only on the screen.
 */
export const findError = ({ occurrence, frame, files, log, screen }) => {
  const message = occurrence.message.split("\n")[0];
  const at = log ? log.lines.findLastIndex((line) => has(line, `${occurrence.type}: ${message}`)) : -1;
  const start = at < 0 ? Math.max((log?.lines.length ?? 0) - EXCERPT.lines, 0) : Math.max(at - EXCERPT.before, 0);
  const near = log?.lines.slice(start, start + EXCERPT.lines) ?? [];
  const isSame = screen?.lines.some((line) => has(line, message)) ?? false;
  const places = [...(at < 0 ? [] : near.slice(at - start)), ...(isSame ? screen.lines : [])];
  const isFrame = frame !== null && places.some((line) => isAt(line, frame, files));
  /** Without any line of code, such as in a log without a stack, nothing says that it was another one. */
  const isUnknown = frame === null || !places.some((line) => placesOf(line).length > 0);
  return { error: at >= 0, frame: isFrame ? "pass" : isUnknown ? "unknown" : "fail", near };
};

const DEVICE_ONLY = new Set(["screenshot", "snapshot", "logs", "record", "trace", "close"]);
/** The arguments of a line of a script: words, JSON strings, or text in single quotes. */
const tokensOf = (line) => {
  const tokens = [];
  const token = /\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\'|[^'])*)'|([^\s"']\S*))(?=\s|$)/y;
  while (token.lastIndex < line.length) {
    const found = token.exec(line);
    if (!found) return null;
    const [, double, single, bare] = found;
    try {
      tokens.push(double !== undefined ? JSON.parse(`"${double}"`) : (single?.replaceAll(String.raw`\'`, "'") ?? bare));
    } catch {
      return null;
    }
  }
  return tokens;
};

/**
 * Reads a script that Agent Device recorded with `open --save-script` (its grammar is in `agent-device help scripting`).
 * Nothing in it is run. What only collects evidence is left out.
 */
export const readScript = (path, clean, tr) => {
  const steps = [];
  let context = {};
  for (const [index, raw] of readText(path, tr).lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [action, ...args] = tokensOf(line) ?? [];
    if (!action || !/^[a-z][a-z-]*$/.test(action))
      throw refuse(
        tr(
          `Line ${index + 1} of ${path} is not a step of an Agent Device script`,
          `La línea ${index + 1} de ${path} no es un paso de un script de Agent Device`,
        ),
      );
    if (action === "context") {
      const pair = /([a-z]+)=(?:"((?:\\.|[^"\\])*)"|(\S+))/g;
      context = Object.fromEntries([...line.matchAll(pair)].map(([, key, quoted, bare]) => [key, quoted ?? bare]));
      continue;
    }
    // It may give a value to a secret of the script.
    if (action === "env" || DEVICE_ONLY.has(action) || (action === "clipboard" && args[0] === "read")) continue;
    // What is typed in a field that asks for something personal is hidden, unless it is already a variable.
    const isPrivate = action === "fill" && (args[0] ?? "").split(/[^\p{L}\p{N}_-]+/u).some(isSensitive);
    steps.push({
      action,
      args: args.map((arg, i) => (isPrivate && i > 0 && !/^\$\{\w+\}$/.test(arg) ? "[redacted]" : clean.text(arg))),
    });
  }
  return { steps: bounded(steps, tr), context };
};

/** Reads the steps that a person wrote, one on each line. */
export const readSteps = (path, clean, tr) =>
  bounded(
    readText(path, tr)
      .lines.map((line) => clean.text(line.replace(/^\s*(?:\d+[.)]|[-*])\s+/, "")))
      .filter(Boolean)
      .map((text) => ({ text })),
    tr,
  );

/** Half of the steps would not be the scenario, so too many are refused instead of cut. */
const bounded = (steps, tr) => {
  if (steps.length === 0) throw refuse(tr("There are no steps in --steps", "No hay pasos en --steps"));
  if (steps.length > MAX_STEPS) throw refuse(tr(`There are more than ${MAX_STEPS} steps`, `Hay más de ${MAX_STEPS} pasos`));
  return steps;
};
