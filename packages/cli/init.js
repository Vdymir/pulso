// `pulso init`: install the JavaScript SDK and write the client file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

/** The parts of the SDK, in the order the generated code lists them. */
const MODULES = ["errors", "analytics", "performance", "flags", "feedback"];

/** The modules of `--only`, or null for the whole SDK. */
const chosenModules = (only, tr) => {
  if (only === undefined) return null;
  const names = only
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.find((name) => !MODULES.includes(name));
  if (unknown !== undefined || !names.length)
    throw Error(
      (unknown ? tr(`Unknown module: ${unknown}. `, `Módulo desconocido: ${unknown}. `) : "") +
        tr("Expected --only with one or more of ", "Se espera --only con uno o más de ") +
        MODULES.join(","),
    );
  return MODULES.every((name) => names.includes(name)) ? null : MODULES.filter((name) => names.includes(name));
};

/** The package to install and the client file for a project with these dependencies. */
const clientFor = ({ endpoint, publicKey, deps, only }) => {
  const shared = { endpoint, publicKey };
  if (!only) {
    const expo = Boolean(deps.expo && deps["expo-router"]);
    const factory = expo ? "createExpoPulso" : "createPulso";
    const from = expo ? "@vdymirlabs/pulso-expo" : "@vdymirlabs/pulso";
    return {
      expo,
      packages: ["@vdymirlabs/pulso", ...(expo ? [from] : [])],
      code: `import { ${factory} } from "${from}";\nexport const pulso = ${factory}(${JSON.stringify(shared, null, 2)});\n`,
    };
  }
  const errorsOnly = only.length === 1 && only[0] === "errors";
  const factory = errorsOnly ? "createErrors" : "createClient";
  const imports = [];
  const lines = Object.entries(shared).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  // `pulso-expo` brings the whole SDK, so a React Native app with some modules gets its platform parts here.
  if (deps["react-native"]) {
    if (deps["@react-native-async-storage/async-storage"]) {
      imports.push('import AsyncStorage from "@react-native-async-storage/async-storage";');
      lines.push("storage: AsyncStorage");
    }
    const app = ["platform: Platform.OS"];
    if (deps["expo-application"]) {
      imports.push('import * as Application from "expo-application";');
      app.push("version: Application.nativeApplicationVersion", "buildNumber: Application.nativeBuildVersion");
    }
    lines.push(`app: {\n${app.map((line) => `    ${line},\n`).join("")}  }`);
    imports.push('import { AppState, Platform } from "react-native";');
    lines.push("appState: AppState");
  }
  if (errorsOnly) imports.push('import { createErrors } from "@vdymirlabs/pulso-errors";');
  else {
    imports.push(`import { createClient, ${only.join(", ")} } from "@vdymirlabs/pulso/modules";`);
    lines.push(`modules: [${only.map((name) => `${name}()`).join(", ")}]`);
  }
  return {
    expo: false,
    packages: [errorsOnly ? "@vdymirlabs/pulso-errors" : "@vdymirlabs/pulso"],
    code: `${imports.join("\n")}\n\nexport const pulso = ${factory}({\n${lines.map((line) => `  ${line},\n`).join("")}});\n`,
  };
};

/** Prove that the server takes the key, with something the app's own modules would send. */
const sendTest = async ({ endpoint, publicKey, only, tr }) => {
  const post = (path, body) =>
    fetch(endpoint + path + "?key=" + encodeURIComponent(publicKey), {
      method: "POST",
      redirect: "error",
      body: JSON.stringify(body),
    });
  const uses = (name) => !only || only.includes(name);
  if (!uses("analytics") && !uses("errors")) {
    if (!(await post("/v1/flags", { context: {} })).ok) throw Error(tr("Public key rejected", "Clave pública rechazada"));
    console.log(tr("Public key accepted", "Clave pública aceptada"));
    return;
  }
  const event = uses("analytics")
    ? { kind: "track", name: "pulso_test" }
    : { kind: "error", type: "PulsoTest", message: "Hello from Pulso", fatal: false, handled: true };
  const res = await post("/v1/ingest", { events: [{ ...event, id: randomUUID(), ts: Date.now() }] });
  if (!res.ok || (await res.json()).accepted !== 1) throw Error(tr("Test event rejected", "Evento de prueba rechazado"));
  console.log(tr("Test event accepted", "Evento de prueba aceptado"));
};

const run = (bin, args, tr) => {
  const result = spawnSync(bin, args, { stdio: "inherit" });
  if (result.status !== 0) throw Error(tr("Failed to install ", "Falló la instalación de ") + args.join(" "));
};

export const init = async ({ values, endpoint, tr, ask, version }) => {
  const only = chosenModules(values.only, tr);
  const publicKey = values.key ?? (await ask(tr("Public key (pk_): ", "Clave pública pk_: ")));
  if (!/^pk_[\w-]+$/.test(publicKey)) throw Error(tr("Invalid public key", "Clave pública inválida"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  const { expo, packages, code } = clientFor({ endpoint, publicKey, deps, only });
  // The errors package depends on the SDK, which is not on npm yet when it comes from local archives.
  const wanted = values.local && packages[0] === "@vdymirlabs/pulso-errors" ? ["@vdymirlabs/pulso", ...packages] : packages;
  const install = wanted.map((name) => {
    if (!values.local) return name;
    const archive = resolve(values.local, name.replace("@vdymirlabs/", "vdymirlabs-") + "-" + version + ".tgz");
    if (!existsSync(archive)) throw Error(tr("Missing ", "Falta ") + archive);
    return archive;
  });
  const pm =
    ["pnpm", "yarn", "bun", "npm"].find((p) => pkg.packageManager?.startsWith(p + "@")) ??
    (existsSync("pnpm-lock.yaml") ? "pnpm" : existsSync("yarn.lock") ? "yarn" : existsSync("bun.lock") ? "bun" : "npm");
  const file = existsSync("tsconfig.json") ? "pulso.ts" : "pulso.mjs";
  console.log(
    deps.expo && deps["expo-router"]
      ? "Expo Router"
      : deps["react-native"]
        ? "React Native"
        : deps.react
          ? "React"
          : "JavaScript",
    file,
    install.join(" "),
  );
  if (existsSync(file)) throw Error(file + tr(" already exists", " ya existe"));
  if (values["dry-run"]) return;
  if (!values["skip-install"]) {
    run(pm, [pm === "npm" ? "install" : "add", ...install], tr);
    if (expo)
      run(
        "npx",
        [
          "expo",
          "install",
          "expo-application",
          "expo-device",
          "expo-updates",
          "@react-native-async-storage/async-storage",
          "@react-native-community/netinfo",
        ],
        tr,
      );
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
  if (only && deps["react-native"] && !deps["@react-native-async-storage/async-storage"])
    console.log(
      tr(
        "Pass a storage, such as AsyncStorage, to keep unsent data after a restart.",
        "Pasa un storage, como AsyncStorage, para conservar lo pendiente de enviar tras un reinicio.",
      ),
    );
  if (values.test) await sendTest({ endpoint, publicKey, only, tr });
};
