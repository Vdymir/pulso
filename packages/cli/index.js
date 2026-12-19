#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    lang: { type: "string" },
    local: { type: "string" },
    endpoint: { type: "string" },
    key: { type: "string" },
    "skip-install": { type: "boolean" },
    test: { type: "boolean" },
    "dry-run": { type: "boolean" },
    app: { type: "string" },
    file: { type: "string" },
    release: { type: "string" },
    platform: { type: "string" },
    map: { type: "string" },
  },
});
const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const tr = (en, es) => (values.lang === "es" ? es : en);
if (values.lang && !["en", "es"].includes(values.lang)) {
  console.error("Expected --lang en or --lang es");
  process.exit(1);
}
if (!["init", "upload-map"].includes(positionals[0])) {
  console.log(
    "pulso init [--lang en|es --local DIR --endpoint URL --key pk_… --test --skip-install --dry-run]\npulso upload-map --endpoint URL --app ID --release VERSION_O_OTA --platform ios --file main.jsbundle --map ruta.map\n  " +
      tr(
        "upload-map reads PULSO_API_TOKEN: an API token with the sourcemaps scope, limited to the app.",
        "upload-map lee PULSO_API_TOKEN: un token de API con el alcance sourcemaps, limitado a la app.",
      ),
  );
  process.exit(positionals[0] ? 1 : 0);
}
const rl = createInterface({ input: process.stdin, output: process.stdout });
try {
  const url = new URL(values.endpoint ?? (await rl.question(tr("Pulso server URL: ", "URL del servidor Pulso: "))));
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
  const endpoint = url.href.replace(/\/+$/, "");
  if (positionals[0] === "upload-map") {
    const { app, release, platform, file, map } = values;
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
    if (!app || !release || !platform || !file || !map || !token)
      throw Error(tr("Missing source map parameters or PULSO_API_TOKEN", "Faltan datos del mapa o PULSO_API_TOKEN"));
    const body = JSON.stringify({ release, platform, file, map: JSON.parse(readFileSync(map, "utf8")) });
    if (!values["dry-run"]) {
      const response = await fetch(endpoint + "/api/apps/" + encodeURIComponent(app) + "/maps", {
        method: "PUT",
        redirect: "error",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body,
      });
      if (!response.ok) {
        const reason = {
          401: tr(
            `check ${tokenEnv}: the token is wrong, expired or revoked`,
            `revisa ${tokenEnv}: el token es incorrecto, caducó o fue revocado`,
          ),
          403: tr("the token lacks the sourcemaps scope", "al token le falta el alcance sourcemaps"),
          404: tr(
            "unknown app ID, or the token is limited to other apps",
            "ID de app desconocido, o el token está limitado a otras apps",
          ),
        }[response.status];
        throw Error(tr("Source map rejected: ", "Mapa rechazado: ") + response.status + (reason ? ` (${reason})` : ""));
      }
      console.log(tr("Source map saved", "Mapa guardado"));
    }
  } else {
    const publicKey = values.key ?? (await rl.question(tr("Public key (pk_): ", "Clave pública pk_: ")));
    if (!/^pk_[\w-]+$/.test(publicKey)) throw Error(tr("Invalid public key", "Clave pública inválida"));
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const deps = { ...pkg.devDependencies, ...pkg.dependencies };
    const expo = Boolean(deps.expo && deps["expo-router"]);
    const modules = ["@vdymirlabs/pulso", ...(expo ? ["@vdymirlabs/pulso-expo"] : [])].map((name) => {
      if (!values.local) return name;
      const archive = resolve(values.local, name.replace("@vdymirlabs/", "vdymirlabs-") + "-" + VERSION + ".tgz");
      if (!existsSync(archive)) throw Error(tr("Missing ", "Falta ") + archive);
      return archive;
    });
    const pm =
      ["pnpm", "yarn", "bun", "npm"].find((p) => pkg.packageManager?.startsWith(p + "@")) ??
      (existsSync("pnpm-lock.yaml") ? "pnpm" : existsSync("yarn.lock") ? "yarn" : existsSync("bun.lock") ? "bun" : "npm");
    const file = existsSync("tsconfig.json") ? "pulso.ts" : "pulso.mjs";
    const factory = expo ? "createExpoPulso" : "createPulso";
    const code =
      "import { " +
      factory +
      " } from " +
      JSON.stringify(expo ? "@vdymirlabs/pulso-expo" : "@vdymirlabs/pulso") +
      ";\nexport const pulso = " +
      factory +
      "(" +
      JSON.stringify({ endpoint, publicKey }, null, 2) +
      ");\n";
    console.log(
      expo ? "Expo Router" : deps["react-native"] ? "React Native" : deps.react ? "React" : "JavaScript",
      file,
      modules.join(" "),
    );
    if (existsSync(file)) throw Error(file + tr(" already exists", " ya existe"));
    if (!values["dry-run"]) {
      if (!values["skip-install"]) {
        const run = (bin, args) => {
          const result = spawnSync(bin, args, { stdio: "inherit" });
          if (result.status !== 0) throw Error(tr("Failed to install ", "Falló la instalación de ") + args.join(" "));
        };
        run(pm, [pm === "npm" ? "install" : "add", ...modules]);
        if (expo)
          run("npx", [
            "expo",
            "install",
            "expo-application",
            "expo-device",
            "expo-updates",
            "@react-native-async-storage/async-storage",
            "@react-native-community/netinfo",
          ]);
      }
      writeFileSync(file, code, { flag: "wx" });
      console.log(
        expo
          ? tr(
              "Mount PulsoProvider from @vdymirlabs/pulso-expo with client={pulso} in your root layout.",
              "Monta PulsoProvider de @vdymirlabs/pulso-expo con client={pulso} en el layout raíz.",
            )
          : tr("Import pulso when your app starts.", "Importa pulso en el arranque de tu app."),
      );
      if (values.test) {
        const res = await fetch(endpoint + "/v1/ingest?key=" + encodeURIComponent(publicKey), {
          method: "POST",
          redirect: "error",
          body: JSON.stringify({ events: [{ kind: "track", name: "pulso_test", id: randomUUID(), ts: Date.now() }] }),
        });
        if (!res.ok || (await res.json()).accepted !== 1) throw Error(tr("Test event rejected", "Evento de prueba rechazado"));
        console.log(tr("Test event accepted", "Evento de prueba aceptado"));
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rl.close();
}
