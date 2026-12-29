#!/usr/bin/env node
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { checkCheckout, checkout, checkoutUsage, isLocalCheckout } from "./checkout.js";
import { checkFix, fix, fixUsage, isLocalFix } from "./fix.js";
import { init } from "./init.js";
import { checkOta, isLocalOta, ota, otaUsage } from "./ota.js";
import { probe, PROBE_OPTIONS, probeUsage } from "./probe.js";
import { checkRegression, regression, regressionUsage } from "./regression.js";
import { checkReproduce, reproduce, reproduceUsage } from "./reproduce.js";

const OPTIONS = {
  help: { type: "boolean", short: "h" },
  lang: { type: "string" },
  local: { type: "string" },
  endpoint: { type: "string" },
  key: { type: "string" },
  only: { type: "string" },
  "skip-install": { type: "boolean" },
  test: { type: "boolean" },
  "dry-run": { type: "boolean" },
  app: { type: "string" },
  file: { type: "string" },
  release: { type: "string" },
  build: { type: "string" },
  platform: { type: "string" },
  map: { type: "string" },
  days: { type: "string" },
  strict: { type: "boolean" },
  project: { type: "string" },
  dir: { type: "string" },
  channel: { type: "string" },
  "runtime-version": { type: "string" },
  certificate: { type: "string" },
  "private-key": { type: "string" },
  "key-id": { type: "string" },
  message: { type: "string" },
  to: { type: "string" },
  commit: { type: "string" },
  evidence: { type: "string" },
  "allow-missing": { type: "string" },
  json: { type: "boolean" },
  from: { type: "string" },
  report: { type: "string" },
  deployment: { type: "string" },
  environment: { type: "string" },
  rollout: { type: "string" },
  update: { type: "string" },
  percentage: { type: "string" },
  pause: { type: "boolean" },
  resume: { type: "boolean" },
  cancel: { type: "boolean" },
  repository: { type: "string" },
  issue: { type: "string" },
  occurrence: { type: "string" },
  force: { type: "boolean" },
  outcome: { type: "string" },
  expected: { type: "string" },
  actual: { type: "string" },
  steps: { type: "string" },
  "agent-device": { type: "string" },
  log: { type: "string" },
  screen: { type: "string" },
  screenshot: { type: "string" },
  device: { type: "string" },
  out: { type: "string" },
  "bundle-id": { type: "string" },
  "expect-text": { type: "string" },
  kit: { type: "string" },
  before: { type: "string" },
  after: { type: "string" },
  fixed: { type: "string" },
  id: { type: "string" },
  reproduction: { type: "string" },
  regression: { type: "string" },
  pr: { type: "string" },
  "affected-commit": { type: "string" },
  ci: { type: "string" },
  "ci-commit": { type: "string" },
  "ci-url": { type: "string" },
  replace: { type: "boolean" },
  ...PROBE_OPTIONS,
};
// App IDs are base64url, so about one in 64 starts with "-", and parseArgs would read `--app -x…` as a missing
// value. A string option therefore takes the next argument as its value unless that argument is one of our flags.
const isFlag = (arg) =>
  arg === "--" || arg === "-h" || (arg.startsWith("--") && Object.hasOwn(OPTIONS, arg.slice(2).split("=")[0]));
const args = [];
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  const next = process.argv[i + 1];
  if (arg === "--") {
    args.push(...process.argv.slice(i));
    break;
  }
  const name = arg.startsWith("--") ? arg.slice(2) : "";
  if (Object.hasOwn(OPTIONS, name) && OPTIONS[name].type === "string" && next?.startsWith("-") && !isFlag(next)) {
    args.push(`${arg}=${next}`);
    i++;
  } else args.push(arg);
}
let parsed;
let parseError;
try {
  parsed = parseArgs({ args, allowPositionals: true, options: OPTIONS });
} catch (error) {
  if (!error?.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
  parseError = error;
  // Read the command and --lang leniently so the error can be reported in the right language.
  parsed = parseArgs({ args, allowPositionals: true, strict: false, options: OPTIONS });
}
const { positionals, values } = parsed;
const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const tr = (en, es) => (values.lang === "es" ? es : en);
const UPLOADS = ["upload-map", "upload-mapping", "upload-dsym", "upload-symbols"];
const USAGE = {
  plan:
    "pulso plan check --endpoint URL --app ID --file events.json [--days 1..90] [--strict] [--lang en|es]\n  " +
    tr("Requires PULSO_API_TOKEN with read access.", "Requiere PULSO_API_TOKEN con acceso de lectura."),
  init: "pulso init [--lang en|es --local DIR --endpoint URL --key pk_… --only errors,flags --test --skip-install --dry-run]",
  "upload-map": tr(
    "pulso upload-map --endpoint URL --app ID --release VERSION_OR_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map",
    "pulso upload-map --endpoint URL --app ID --release VERSION_O_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map",
  ),
  "upload-mapping":
    "pulso upload-mapping --endpoint URL --app ID --release 1.4.0 --build 42 --file app/build/outputs/mapping/release/mapping.txt",
  "upload-dsym": "pulso upload-dsym --endpoint URL --app ID --file MyApp.app.dSYM",
  "upload-symbols": "pulso upload-symbols --endpoint URL --app ID --file build/symbols",
  ota: otaUsage(tr),
  checkout: checkoutUsage(tr),
  reproduce: reproduceUsage(tr),
  regression: regressionUsage(tr),
  fix: fixUsage(tr),
  probe: probeUsage(tr),
};
const command = positionals[0];
const known = Object.hasOwn(USAGE, command ?? "");
const usage = (names) =>
  names.map((name) => USAGE[name]).join("\n") +
  (names.some((name) => UPLOADS.includes(name))
    ? "\n  " +
      tr(
        "Uploads read PULSO_API_TOKEN: an API token with the sourcemaps scope, limited to the app.",
        "Las subidas leen PULSO_API_TOKEN: un token de API con el alcance sourcemaps, limitado a la app.",
      )
    : "");
if (parseError) {
  // One line naming the flag instead of Node's stack trace, then the usage of the command it was given to.
  const flag = /'(-[^' ]*)/.exec(parseError.message)?.[1] ?? "";
  const option = OPTIONS[flag.replace(/^--?/, "")];
  console.error(
    parseError.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
      ? tr(`Unknown flag: ${flag}`, `Opción desconocida: ${flag}`)
      : parseError.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" && option
        ? option.type === "boolean"
          ? tr(`${flag} does not take a value`, `${flag} no admite un valor`)
          : tr(`${flag} needs a value`, `${flag} necesita un valor`)
        : parseError.message.split("\n")[0],
  );
  console.error(usage(known ? [command] : Object.keys(USAGE)));
  process.exit(1);
}
if (command !== "plan" && (values.days !== undefined || values.strict)) {
  console.error(tr("--days and --strict require plan check", "--days y --strict requieren plan check"));
  process.exit(1);
}
if (values.lang && !["en", "es"].includes(values.lang)) {
  console.error("Expected --lang en or --lang es");
  process.exit(1);
}
if (values.help || !known) {
  // `pulso <command> --help` shows only that command; anything else shows every command.
  console.log(usage(values.help && known ? [command] : Object.keys(USAGE)));
  // Asking for help succeeds; an unknown command fails even with --help.
  process.exit(command && !known ? 1 : 0);
}
const checkEndpoint = (given) => {
  const url = new URL(given);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw Error(
      tr(
        "Use HTTPS or localhost without credentials or query parameters",
        "Usa HTTPS o localhost, sin credenciales ni parámetros",
      ),
    );
  return url.href.replace(/\/+$/, "");
};
// Before readline, which would take Ctrl+C from it.
if (command === "probe") {
  const code = await probe({ positionals, values, endpointOf: checkEndpoint, tr }).catch((error) => {
    console.error(error.message);
    return 1;
  });
  process.exit(code);
}
const rl = createInterface({ input: process.stdin, output: process.stdout });
const readEndpoint = async () =>
  checkEndpoint(values.endpoint ?? (await rl.question(tr("Pulso server URL: ", "URL del servidor Pulso: "))));
try {
  if (
    command === "plan" &&
    (positionals.length !== 2 ||
      positionals[1] !== "check" ||
      !values.endpoint ||
      !values.app ||
      !values.file ||
      Object.keys(values).some((key) => !["endpoint", "app", "file", "days", "strict", "lang"].includes(key)))
  )
    throw Error(USAGE.plan);
  if (command === "ota") checkOta(positionals, values, tr);
  if (command === "checkout") checkCheckout(positionals, values, tr);
  if (command === "reproduce") checkReproduce(positionals, values, tr);
  if (command === "regression") checkRegression(positionals, values, tr);
  if (command === "fix") checkFix(positionals, values, tr);
  const isLocal =
    command === "reproduce" ||
    command === "regression" ||
    (command === "fix" && isLocalFix(positionals, values)) ||
    (command === "ota" && isLocalOta(positionals)) ||
    (command === "checkout" && isLocalCheckout(positionals));
  const endpoint = isLocal ? null : await readEndpoint();
  if (command === "plan") {
    const token = process.env.PULSO_API_TOKEN?.trim();
    if (!token) throw Error(USAGE.plan);
    if (!/^[a-zA-Z0-9_-]+$/.test(values.app)) throw Error(tr("Invalid app ID", "ID de app inválido"));
    const days = values.days ?? "30";
    if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(days)) throw Error(tr("Expected --days 1..90", "Se espera --days de 1 a 90"));
    const tooLarge = tr("Plan exceeds the 256,000 byte request limit", "El plan supera el límite de 256 000 bytes");
    if (statSync(values.file).size > 256000) throw Error(tooLarge);
    const raw = readFileSync(values.file, "utf8");
    let plan;
    try {
      plan = JSON.parse(raw);
    } catch {
      throw Error(tr("Invalid JSON in plan file", "JSON inválido en el archivo del plan"));
    }
    const body = JSON.stringify({ plan, days: Number(days) });
    if (Buffer.byteLength(body) > 256000) throw Error(tooLarge);
    const response = await fetch(endpoint + "/api/apps/" + values.app + "/plan-check", {
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body,
    });
    if (!response.ok) {
      // The server explains a rejected plan in { error, detail }, for example which name broke the naming rule.
      const failure = await response.json().catch(() => null);
      const reason = [failure?.error, failure?.detail].filter((x) => typeof x === "string" && x).join(": ");
      throw Error(
        tr("Plan check failed", "Falló la comprobación del plan") +
          " (HTTP " +
          response.status +
          ")" +
          (reason ? ": " + reason : ""),
      );
    }
    const report = await response.json().catch(() => null);
    const counts = ["missingEvents", "driftEvents", "unexpectedEvents"].map((key) => report?.summary?.[key]);
    if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0))
      throw Error(tr("Invalid plan report", "Informe del plan inválido"));
    console.log(JSON.stringify(report));
    if (values.strict && counts.some((n) => n > 0)) process.exitCode = 2;
  } else if (command === "ota") {
    await ota({ positionals, values, endpoint, tr });
  } else if (command === "checkout") {
    await checkout({ positionals, values, endpoint, tr });
  } else if (command === "reproduce") {
    await reproduce({ positionals, values, tr });
  } else if (command === "regression") {
    await regression({ positionals, values, tr });
  } else if (command === "fix") {
    await fix({ positionals, values, endpoint, tr });
  } else if (UPLOADS.includes(positionals[0])) {
    const { app, release, platform, file, map, build } = values;
    // PULSO_ADMIN_TOKEN is the deprecated fallback: it grants full access to the server.
    const apiToken = process.env.PULSO_API_TOKEN?.trim();
    const token = apiToken || process.env.PULSO_ADMIN_TOKEN?.trim();
    const tokenEnv = apiToken ? "PULSO_API_TOKEN" : "PULSO_ADMIN_TOKEN";
    if (token && !apiToken)
      console.error(
        tr(
          "PULSO_ADMIN_TOKEN is deprecated and grants full access. Create an API token with only the sourcemaps scope (dashboard → Access) and set it as PULSO_API_TOKEN.",
          "PULSO_ADMIN_TOKEN está obsoleto y da acceso completo. Crea un token de API solo con el alcance sourcemaps (panel → Acceso) y defínelo como PULSO_API_TOKEN.",
        ),
      );
    const upload = async (path, body, contentType, failure) => {
      if (values["dry-run"]) return null;
      const response = await fetch(endpoint + "/api/apps/" + encodeURIComponent(app) + path, {
        method: "PUT",
        redirect: "error",
        headers: { authorization: "Bearer " + token, "content-type": contentType },
        body,
      });
      if (!response.ok) {
        const reason = {
          400: await response
            .json()
            .then((b) => b.error)
            .catch(() => undefined),
          401: tr(
            `check ${tokenEnv}: the token is wrong, expired or revoked`,
            `revisa ${tokenEnv}: el token es incorrecto, caducó o fue revocado`,
          ),
          403: tr("the token lacks the sourcemaps scope", "al token le falta el alcance sourcemaps"),
          404: tr(
            "unknown app ID, or the token is limited to other apps",
            "ID de app desconocido, o el token está limitado a otras apps",
          ),
          413: tr("the file is too large", "el archivo es demasiado grande"),
        }[response.status];
        throw Error(failure + response.status + (reason ? ` (${reason})` : ""));
      }
      return response.status === 204 ? null : response.json();
    };
    if (positionals[0] === "upload-map") {
      if (!app || !release || !platform || !file || !map || !token)
        throw Error(tr("Missing source map parameters or PULSO_API_TOKEN", "Faltan datos del mapa o PULSO_API_TOKEN"));
      const body = JSON.stringify({ release, platform, file, map: JSON.parse(readFileSync(map, "utf8")) });
      await upload("/maps", body, "application/json", tr("Source map rejected: ", "Mapa rechazado: "));
      console.log(
        values["dry-run"]
          ? tr(
              `Would upload ${map} for ${file} (${platform} ${release})`,
              `Se subiría ${map} para ${file} (${platform} ${release})`,
            )
          : tr("Source map saved", "Mapa guardado"),
      );
    } else if (positionals[0] === "upload-mapping") {
      // An R8 mapping only fits the build it came from, so both the version and the build number are required.
      if (!app || !release || !build || !file || !token)
        throw Error(
          tr(
            "upload-mapping needs --app, --release, --build, --file and PULSO_API_TOKEN",
            "upload-mapping necesita --app, --release, --build, --file y PULSO_API_TOKEN",
          ),
        );
      const query = new URLSearchParams({ release, build, name: basename(file) });
      const result = await upload(
        "/debug-files/r8?" + query,
        readFileSync(file),
        "text/plain",
        tr("Mapping rejected: ", "Mapping rechazado: "),
      );
      console.log(
        values["dry-run"]
          ? tr(`Would upload ${file} for ${release} (${build})`, `Se subiría ${file} para ${release} (${build})`)
          : tr(`R8 mapping saved for ${release} (${build})`, `Mapping de R8 guardado para ${release} (${build})`) +
              (result?.files?.[0]?.mapId ? ` · pg_map_id ${result.files[0].mapId.slice(0, 12)}` : ""),
      );
    } else if (positionals[0] === "upload-symbols") {
      if (!app || !file || !token)
        throw Error(
          tr("upload-symbols needs --app, --file and PULSO_API_TOKEN", "upload-symbols necesita --app, --file y PULSO_API_TOKEN"),
        );
      // Accepts one ELF file or a folder searched recursively: unstripped NDK libraries (.so) and the .symbols
      // files of a Flutter build with --split-debug-info. Files are recognized by their ELF magic number.
      const isElf = (path) => {
        const fd = openSync(path, "r");
        try {
          const magic = Buffer.alloc(4);
          return readSync(fd, magic, 0, 4, 0) === 4 && magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
        } finally {
          closeSync(fd);
        }
      };
      const elfFiles = (path) => {
        const stat = statSync(path);
        if (stat.isFile()) return isElf(path) ? [path] : [];
        if (!stat.isDirectory()) return [];
        return readdirSync(path)
          .sort()
          .flatMap((name) => elfFiles(join(path, name)));
      };
      const found = elfFiles(file);
      if (found.length === 0)
        throw Error(tr("No ELF symbol file found in ", "No se encontró ningún archivo de símbolos ELF en ") + file);
      for (const elf of found) {
        const result = await upload(
          "/debug-files/elf?" + new URLSearchParams({ name: basename(elf) }),
          readFileSync(elf),
          "application/octet-stream",
          tr(`${basename(elf)} rejected: `, `${basename(elf)} rechazado: `),
        );
        const saved = result?.files?.[0];
        const stripped = saved && !saved.debugInfo ? tr(", no debug info", ", sin información de depuración") : "";
        console.log(
          values["dry-run"]
            ? tr(`Would upload ${elf}`, `Se subiría ${elf}`)
            : tr("Symbols saved: ", "Símbolos guardados: ") + `${basename(elf)} (${saved?.arch} ${saved?.buildId}${stripped})`,
        );
      }
    } else {
      if (!app || !file || !token)
        throw Error(
          tr("upload-dsym needs --app, --file and PULSO_API_TOKEN", "upload-dsym necesita --app, --file y PULSO_API_TOKEN"),
        );
      // Accepts a .dSYM bundle, a folder of them (such as an .xcarchive's dSYMs) or one DWARF file.
      const dwarfFiles = (path) => {
        if (!statSync(path).isDirectory()) return [path];
        const dwarf = join(path, "Contents", "Resources", "DWARF");
        if (existsSync(dwarf)) return readdirSync(dwarf).map((name) => join(dwarf, name));
        return readdirSync(path)
          .filter((name) => name.endsWith(".dSYM"))
          .flatMap((name) => dwarfFiles(join(path, name)));
      };
      const found = dwarfFiles(file);
      if (found.length === 0) throw Error(tr("No dSYM found in ", "No se encontró ningún dSYM en ") + file);
      for (const dwarf of found) {
        const result = await upload(
          "/debug-files/dsym?" + new URLSearchParams({ name: basename(dwarf) }),
          readFileSync(dwarf),
          "application/octet-stream",
          tr(`dSYM ${basename(dwarf)} rejected: `, `dSYM ${basename(dwarf)} rechazado: `),
        );
        const slices = result?.files?.map((f) => `${f.arch} ${f.uuid}`).join(", ");
        console.log(
          values["dry-run"]
            ? tr(`Would upload ${dwarf}`, `Se subiría ${dwarf}`)
            : tr(`dSYM saved: ${basename(dwarf)} (${slices})`, `dSYM guardado: ${basename(dwarf)} (${slices})`),
        );
      }
    }
  } else {
    await init({ values, endpoint, tr, ask: (question) => rl.question(question), version: VERSION });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = error.exitCode ?? 1;
} finally {
  rl.close();
}
