// The settings of the probe. Secrets only come from the environment or from files: an argument can be read by every
// process of the machine. Errors name the setting and never its value.
import { readFileSync, statSync } from "node:fs";
import { parseJson, isLoopback } from "./probe-http.js";

const MAX_DESTINATIONS = 10;

/** A secret from NAME or from the file that NAME_FILE says. */
const secret = (name, { tr, warn }) => {
  const value = process.env[name]?.trim();
  const path = process.env[`${name}_FILE`]?.trim();
  if (value && path) throw Error(tr(`Set ${name} or ${name}_FILE, not both`, `Define ${name} o ${name}_FILE, no los dos`));
  if (!path) return value || null;
  let text;
  try {
    text = readFileSync(path, "utf8").trim();
    // Docker mounts its secrets read-only for everyone in the container, so this only warns.
    if (process.platform !== "win32" && statSync(path).mode & 0o022)
      warn(tr(`Other users can change the file of ${name}_FILE`, `Otros usuarios pueden cambiar el archivo de ${name}_FILE`));
  } catch {
    throw Error(tr(`${name}_FILE cannot be read`, `No se puede leer ${name}_FILE`));
  }
  if (!text) throw Error(tr(`The file of ${name}_FILE is empty`, `El archivo de ${name}_FILE está vacío`));
  return text;
};

const text = (x, max = 2_000) => typeof x === "string" && x.length > 0 && x.length <= max;
const urlOf = (x) => (text(x) && URL.canParse(x) ? new URL(x) : null);
const isHttps = (x) => urlOf(x)?.protocol === "https:";
/** What each type needs, with the same fields and rules as PULSO_ALERT_DESTINATIONS (docs/alert-destinations.md). */
const TYPES = {
  webhook: {
    url: (x) => isHttps(x) || (urlOf(x)?.protocol === "http:" && isLoopback(urlOf(x))),
    secret: (x) => x === undefined || (text(x, 256) && x.length >= 16),
  },
  slack: { url: (x) => isHttps(x) && ["hooks.slack.com", "hooks.slack-gov.com"].includes(urlOf(x).hostname) },
  discord: {
    url: (x) =>
      isHttps(x) &&
      /^((ptb|canary)\.)?(discord|discordapp)\.com$/.test(urlOf(x).hostname) &&
      /^\/api\/(v\d+\/)?webhooks\//.test(urlOf(x).pathname),
  },
  telegram: {
    botToken: (x) => text(x) && /^\d+:[A-Za-z0-9_-]{20,}$/.test(x),
    chatId: (x) => Number.isSafeInteger(x) || (text(x) && /^(-?\d+|@[A-Za-z]\w{3,})$/.test(x)),
    threadId: (x) => x === undefined || (Number.isSafeInteger(x) && x > 0),
  },
  email: {
    endpoint: isHttps,
    apiKey: (x) => text(x, 512) && /^[\x21-\x7e]+$/.test(x),
    from: (x) => text(x, 200),
    to: (x) => Array.isArray(x) && x.length > 0 && x.length <= 20 && x.every((to) => text(to, 254) && to.includes("@")),
  },
};
const BASE = {
  id: (x) => text(x) && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(x),
  name: (x) => text(x, 80),
  locale: (x) => x === undefined || ["en", "es"].includes(x),
};

export const parseDestinations = (raw, tr) => {
  if (!raw) return [];
  const list = parseJson(raw);
  const wrong = (what) => Error(`PULSO_PROBE_DESTINATIONS: ${what}`);
  if (!Array.isArray(list) || list.length > MAX_DESTINATIONS)
    throw wrong(
      tr(`it must be a JSON list of up to ${MAX_DESTINATIONS}`, `debe ser una lista JSON de hasta ${MAX_DESTINATIONS}`),
    );
  const ids = new Set();
  return list.map((entry, i) => {
    if (!Object.hasOwn(TYPES, entry?.type ?? ""))
      throw wrong(`${i}.type: ${tr("the probe takes", "la sonda admite")} ${Object.keys(TYPES).join(", ")}`);
    for (const [field, check] of Object.entries({ ...BASE, ...TYPES[entry.type] }))
      if (!check(entry[field])) throw wrong(`${i}.${field} ${tr("is missing or not valid", "falta o no es válido")}`);
    if (ids.has(entry.id)) throw wrong(tr(`${i}.id is repeated`, `${i}.id está repetido`));
    ids.add(entry.id);
    return { ...entry, locale: entry.locale ?? "en" };
  });
};

/** The address that a destination is sent to, without the part that may be secret. */
const originOf = (d) => new URL(d.type === "telegram" ? "https://api.telegram.org" : (d.url ?? d.endpoint)).origin;

/**
 * What else must answer before a failure counts. Without --control, the servers that take the messages: if they cannot
 * be reached, no message would arrive either.
 */
const controlsOf = (given, endpoint, destinations, tr) => {
  const pulso = new URL(endpoint);
  if (given === undefined) {
    const others = destinations
      .map(originOf)
      .filter((url) => new URL(url).hostname !== pulso.hostname && !isLoopback(new URL(url)));
    if (others.length === 0)
      throw Error(
        tr(
          "Pass --control with an HTTPS address that is not on the server of Pulso. Without it, the probe cannot tell an outage from its own network.",
          "Pasa --control con una dirección HTTPS que no esté en el servidor de Pulso. Sin ella, la sonda no distingue una caída de un fallo de su propia red.",
        ),
      );
    return [...new Set(others)];
  }
  const urls = given.split(",").map((url) => url.trim());
  for (const url of urls) {
    const control = urlOf(url);
    // On the same machine as the probe, a control proves nothing about its network. It is only useful to try things.
    const local = control?.protocol === "http:" && isLoopback(control) && isLoopback(pulso);
    if (!control || control.username || control.password || !(control.protocol === "https:" || local))
      throw Error(
        tr("--control takes HTTPS addresses, separated by commas", "--control recibe direcciones HTTPS, separadas por comas"),
      );
    if (control.host === pulso.host || (control.hostname === pulso.hostname && !local))
      throw Error(tr("--control must be on another server than Pulso", "--control debe estar en otro servidor que Pulso"));
  }
  return urls;
};

export const readConfig = ({ values, endpoint, numbers, tr, warn }) => {
  const destinations = parseDestinations(secret("PULSO_PROBE_DESTINATIONS", { tr, warn }), tr);
  if (destinations.length === 0 && !values.once)
    throw Error(
      tr(
        "Set PULSO_PROBE_DESTINATIONS, or nobody would be told. Only --once works without it, with its exit code.",
        "Define PULSO_PROBE_DESTINATIONS, o nadie recibiría el aviso. Solo --once funciona sin ella, con su código de salida.",
      ),
    );
  const token = secret("PULSO_PROBE_TOKEN", { tr, warn });
  if (token !== null && !/^prb_[A-Za-z0-9_-]{20,}$/.test(token))
    throw Error(
      tr(
        "PULSO_PROBE_TOKEN is not the credential of a probe, which begins with prb_. Never give the probe another token.",
        "PULSO_PROBE_TOKEN no es la credencial de una sonda, que empieza por prb_. Nunca le des otro token a la sonda.",
      ),
    );
  return {
    endpoint,
    destinations,
    token,
    controls: controlsOf(values.control, endpoint, destinations, tr),
    // Names go to messages, so nothing in them can break a line or change its order.
    name:
      (values.name ?? "")
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
        .trim()
        .slice(0, 80) || null,
    ...numbers,
  };
};

/** Takes every secret out of a text that is going to be printed. */
export const createCensor = ({ destinations, token }) => {
  const secrets = destinations.flatMap((d) =>
    [d.url, d.url && new URL(d.url).pathname, d.secret, d.botToken, d.apiKey].filter((x) => x && x.length > 3),
  );
  if (token) secrets.push(token);
  secrets.sort((a, b) => b.length - a.length);
  return (line) => secrets.reduce((clean, x) => clean.replaceAll(x, "***"), String(line));
};
