// The installation code for JavaScript. An app that uses only some modules installs and creates only those.
import type { Module } from "../../api.ts";
import { tr } from "../../locale.ts";

/** Purchases come from RevenueCat, so that module has no part in the SDK. */
const SDK_MODULES = ["errors", "analytics", "performance", "flags", "feedback"] as const satisfies Module[];

const lines = (...parts: (string | false)[]) => parts.filter((part) => part !== false).join("\n");
const indent = (code: string) => code.replaceAll(/^(?=.)/gm, "  ");

/** The modules of the SDK that an app uses, or null when it uses all of them and `createPulso` is simpler. */
export const sdkSubset = (modules: Module[]) => {
  const used = SDK_MODULES.filter((module) => modules.includes(module));
  return used.length === SDK_MODULES.length ? null : used;
};

/** How to create the client: the package, what to import, the function and the options that depend on the modules. */
const setup = (modules: Module[]) => {
  const used = sdkSubset(modules);
  const defaults = 'defaults: { "new-paywall": "control" }';
  if (!used)
    return {
      pkg: "@vdymirlabs/pulso",
      imports: 'import { createPulso } from "@vdymirlabs/pulso";',
      factory: "createPulso",
      web: `${defaults},\nperformance: { instrumentFetch: true },`,
      native: false as const,
    };
  if (used.length === 1 && used[0] === "errors")
    return {
      pkg: "@vdymirlabs/pulso-errors",
      imports: 'import { createErrors } from "@vdymirlabs/pulso-errors";',
      factory: "createErrors",
      web: false as const,
      native: false as const,
    };
  const calls = (options: Partial<Record<Module, string>>) =>
    `modules: [${used.map((module) => `${module}(${options[module] ?? ""})`).join(", ")}],`;
  return {
    pkg: "@vdymirlabs/pulso",
    imports: `import { createClient, ${used.join(", ")} } from "@vdymirlabs/pulso/modules";`,
    factory: "createClient",
    web: calls({ flags: `{ ${defaults} }`, performance: "{ instrumentFetch: true }" }),
    native: calls({}),
  };
};

export const webInstall = (endpoint: string, publicKey: string, modules: Module[]) => {
  const { pkg, imports, factory, web } = setup(modules);
  return lines(
    `pnpm add ${pkg}

// pulso.ts — ${tr("create once outside React", "créalo una vez, fuera de React")}
${imports}

export const pulso = ${factory}({
  endpoint: "${endpoint}",
  publicKey: "${publicKey}",
  app: { version: "1.0.0" },`,
    web && indent(web),
    "});",
    modules.includes("analytics") && '\npulso.track("signup_completed", { method: "google" });',
    modules.includes("performance") && `${modules.includes("analytics") ? "" : "\n"}pulso.markAppReady();`,
  );
};

export const expoInstall = (endpoint: string, publicKey: string, modules: Module[]) => {
  const { pkg, imports, factory, native } = setup(modules);
  const uses = (module: Module) => modules.includes(module);
  /** Linking purchases to people is part of analytics. */
  const purchases = uses("revenue") && uses("analytics");
  const boundary = `<PulsoErrorBoundary${factory === "createErrors" ? " client={pulso}" : ""} fallback={<Text>${tr("Something went wrong", "Algo salió mal")}</Text>}>
  <App />
</PulsoErrorBoundary>`;
  const app = uses("errors") ? boundary : "<App />";
  return lines(
    `import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Updates from "expo-updates";`,
    purchases && 'import Purchases from "react-native-purchases";',
    imports,
    factory === "createErrors"
      ? `import { PulsoErrorBoundary } from "${pkg}/react";`
      : `import { ${uses("errors") ? "PulsoErrorBoundary, " : ""}PulsoProvider${uses("analytics") ? ", useScreen" : ""} } from "@vdymirlabs/pulso/react";`,
    `
export const pulso = ${factory}({
  endpoint: "${endpoint}",
  publicKey: "${publicKey}",
  storage: AsyncStorage,
  appState: AppState, // ${tr("know when the app goes to the background", "saber cuándo la app pasa a segundo plano")}
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    updateId: Updates.updateId,
    channel: Updates.channel,
  },`,
    native && indent(native),
    "});",
    purchases &&
      `
// ${tr("Use the same ID for Pulso and RevenueCat at sign-in.", "Al iniciar sesión: el MISMO id en Pulso y en RevenueCat cruza ingresos con uso.")}
await Purchases.logIn(user.id);
await pulso.identify(user.id, { plan: "free" });

// ${tr("Link anonymous RevenueCat users by appUserID.", "Usuarios anónimos de RevenueCat: enlaza su appUserID.")}
pulso.linkRevenueCat(await Purchases.getAppUserID());`,
    `
// ${tr("At the root", "En la raíz")}`,
    factory === "createErrors" ? `${app};` : `<PulsoProvider client={pulso}>\n${indent(app)}\n</PulsoProvider>;`,
    uses("analytics") && `\n// ${tr("On each screen", "En cada pantalla")}\nuseScreen("Paywall");`,
  );
};
