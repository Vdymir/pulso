// The installation code that Settings shows for each SDK.
import { version as SDK_VERSION } from "../../../package.json";
import type { Module } from "../../api.ts";
import { tr } from "../../locale.ts";

export interface Sdk {
  id: string;
  label: string;
  /** Where the package comes from. */
  how: string;
  code: string;
}

/** The smallest working setup of every SDK, with this app's key. The names match the samples in `examples/`. */
export const installs = (endpoint: string, publicKey: string, modules: Module[]): Sdk[] => {
  const uses = (...any: Module[]) => any.some((m) => modules.includes(m));
  /** A piece of code for apps with any of these modules. */
  const when = (needs: Module | Module[], code: string) => (uses(...[needs].flat()) ? code : "");
  /** Performance needs analytics consent. Without an entry here, a module sends nothing until the app calls it. */
  const analytics = uses("analytics", "performance"),
    performance = uses("performance"),
    crashes = uses("errors");
  const consent =
    analytics && performance && crashes
      ? ""
      : `
  consent: { analytics: ${analytics}, performance: ${performance}, crashes: ${crashes} },`;
  /** Swift, Kotlin and Multiplatform read flags and send feedback only with analytics consent. */
  const native = { analytics: analytics || uses("flags", "feedback"), performance, crashes };
  const nativeConsent = (separator: string) =>
    native.analytics && performance && crashes
      ? ""
      : `pulso.configureConsent(${Object.entries(native)
          .map(([name, on]) => `${name}${separator}${on}`)
          .join(", ")})`;
  const web = `pnpm add @vdymirlabs/pulso

// pulso.ts — ${tr("create once outside React", "créalo una vez, fuera de React")}
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${publicKey}",
  app: { version: "1.0.0" },${consent}${when(
    "flags",
    `
  defaults: { "new-paywall": "control" },`,
  )}${when(
    "performance",
    `
  performance: { instrumentFetch: true },`,
  )}
});
${when(
  "analytics",
  `
pulso.track("signup_completed", { method: "google" });`,
)}${when(
    "performance",
    `
pulso.markAppReady();`,
  )}`.trimEnd();

  const expo = `import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Updates from "expo-updates";${when(
    "revenue",
    `
import Purchases from "react-native-purchases";`,
  )}
import { createPulso } from "@vdymirlabs/pulso";
import { ${when("errors", "PulsoErrorBoundary, ")}PulsoProvider${when("analytics", ", useScreen")} } from "@vdymirlabs/pulso/react";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${publicKey}",
  storage: AsyncStorage,
  appState: AppState, // ${tr("track background sessions", "sesiones al ir a segundo plano")}
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    updateId: Updates.updateId,
    channel: Updates.channel,
  },${consent}
});
${when(
  "revenue",
  `
// ${tr("Use the same ID for Pulso and RevenueCat at sign-in.", "Al iniciar sesión: el MISMO id en Pulso y en RevenueCat cruza ingresos con uso.")}
await Purchases.logIn(user.id);
await pulso.identify(user.id, { plan: "free" });

// ${tr("Link anonymous RevenueCat users by appUserID.", "Usuarios anónimos de RevenueCat: enlaza su appUserID.")}
pulso.linkRevenueCat(await Purchases.getAppUserID());
`,
)}
// ${tr("At the root", "En la raíz")}
<PulsoProvider client={pulso}>
${
  crashes
    ? `  <PulsoErrorBoundary fallback={<Text>${tr("Something went wrong", "Algo salió mal")}</Text>}>
    <App />
  </PulsoErrorBoundary>`
    : "  <App />"
}
</PulsoProvider>;${when(
    "analytics",
    `

// ${tr("On each screen", "En cada pantalla")}
useScreen("Paywall");`,
  )}`;

  const swift = `import Pulso

let pulso = try Pulso(publicKey: "${publicKey}", endpoint: URL(string: "${endpoint}")!)${
    nativeConsent(": ") &&
    `
await ${nativeConsent(": ")}`
  }
${when(
  "analytics",
  `
await pulso.identify(user.id, traits: ["plan": "free"])
await pulso.track("signup_completed", ["method": "google"])`,
)}${when("errors", "\nawait pulso.collectNativeCrashes()")}${when("performance", "\nawait pulso.markAppReady()")}

// ${tr("When the scene goes to the background", "Cuando la escena pasa a segundo plano")}
await pulso.background()`;

  const kotlin = `// build.gradle.kts
implementation("dev.pulso:pulso-kotlin:${SDK_VERSION}")

// ${tr("Once, for example in your Application", "Una vez, por ejemplo en tu Application")}
import dev.pulso.Pulso${when("errors", "\nimport dev.pulso.collectNativeCrashes")}

val pulso = Pulso(
    "${publicKey}",
    "${endpoint}",
    filesDir,
    version = BuildConfig.VERSION_NAME,
    buildNumber = BuildConfig.VERSION_CODE.toString(),
)${
    nativeConsent(" = ") &&
    `
${nativeConsent(" = ")}`
  }${when("errors", "\npulso.installCrashHandler()\npulso.collectNativeCrashes(this)")}
${when(
  "analytics",
  `
pulso.identify(user.id, mapOf("plan" to "free"))
pulso.track("signup_completed", mapOf("method" to "google"))`,
)}${when("performance", "\npulso.markAppReady()")}`.trimEnd();

  const flutter = `import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final pulso = await Pulso.create(
    publicKey: '${publicKey}',
    endpoint: '${endpoint}',
    appVersion: '1.0.0',
    buildNumber: '1',
    captureUnhandled: ${crashes},
  );${
    nativeConsent(": ") &&
    `
  ${nativeConsent(": ")};`
  }${when("errors", "\n  await pulso.collectNativeCrashes();")}

  runApp(${analytics ? "MaterialApp(navigatorObservers: [pulso.navigatorObserver], home: const Home())" : "const MaterialApp(home: Home())"});${when(
    "performance",
    `
  WidgetsBinding.instance.addPostFrameCallback((_) => pulso.markAppReady());`,
  )}
}`;

  const multiplatform = `// commonMain
implementation("dev.pulso:pulso-multiplatform:${SDK_VERSION}")

// ${tr("On one background worker, with your own storage and HTTP client", "En un único worker, con tu almacenamiento y tu cliente HTTP")}
val pulso = dev.pulso.shared.Pulso(
    "${endpoint}", "${publicKey}", "ios",
    restored = store.read(),
    persist = { store.write(it) },
    post = { url, body -> http.postJson(url, body) },
)${
    nativeConsent(" = ") &&
    `
${nativeConsent(" = ")}`
  }${when(
    "analytics",
    `
pulso.track("signup_completed")`,
  )}
while (pulso.pending > 0 && pulso.flush()) { /* ${tr("drain the queue", "vacía la cola")} */ }`;

  return [
    {
      id: "web",
      label: tr("Web and Node", "Web y Node"),
      how: tr("From npm. Create the client once, outside React.", "Desde npm. Crea el cliente una vez, fuera de React."),
      code: web,
    },
    {
      id: "expo",
      label: "React Native, Expo",
      how: tr("The same npm package, with your storage and app state.", "El mismo paquete de npm, con tu almacenamiento."),
      code: expo,
    },
    {
      id: "swift",
      label: "Swift",
      how: tr("Add sdks/swift as a local Swift package.", "Añade sdks/swift como paquete Swift local."),
      code: swift,
    },
    {
      id: "kotlin",
      label: "Kotlin (Android)",
      how: tr("Include sdks/kotlin as a composite Gradle build.", "Incluye sdks/kotlin como build compuesta de Gradle."),
      code: kotlin,
    },
    {
      id: "flutter",
      label: "Flutter",
      how: tr("Add sdks/flutter as a path dependency.", "Añade sdks/flutter como dependencia local."),
      code: flutter,
    },
    {
      id: "multiplatform",
      label: "Kotlin Multiplatform",
      how: tr(
        "Publish sdks/kotlin-multiplatform to your local Maven repository.",
        "Publica sdks/kotlin-multiplatform en tu repositorio Maven local.",
      ),
      code: multiplatform,
    },
  ];
};
