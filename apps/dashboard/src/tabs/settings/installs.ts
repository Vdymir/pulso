// The installation code that Settings shows for each SDK.
import { version as SDK_VERSION } from "../../../package.json";
import type { Module } from "../../api.ts";
import { tr } from "../../locale.ts";
import { expoInstall, sdkSubset, webInstall } from "./installs-js.ts";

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
  const screens = uses("analytics", "performance");
  /** The `modules` option, in the syntax of each SDK. Nothing for an app that uses them all. */
  const subset = sdkSubset(modules);
  const option = (code: (names: string[]) => string) => (subset ? code(subset) : "");
  const enumNames = (names: string[]) => names.map((name) => `PulsoModule.${name.toUpperCase()}`).join(", ");
  const swift = `import Pulso

let pulso = try Pulso(
  publicKey: "${publicKey}", endpoint: URL(string: "${endpoint}")!${option(
    (names) => `,
  modules: [${names.map((name) => `.${name}`).join(", ")}]`,
  )})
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
import dev.pulso.Pulso${option(() => "\nimport dev.pulso.PulsoModule")}${when("errors", "\nimport dev.pulso.collectNativeCrashes")}

val pulso = Pulso(
    "${publicKey}",
    "${endpoint}",
    filesDir,
    version = BuildConfig.VERSION_NAME,
    buildNumber = BuildConfig.VERSION_CODE.toString(),${option(
      (names) => `
    modules = setOf(${enumNames(names)}),`,
    )}
)${when("errors", "\npulso.installCrashHandler()\npulso.collectNativeCrashes(this)")}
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
    captureUnhandled: ${uses("errors")},${option(
      (names) => `
    modules: {${names.map((name) => `PulsoModule.${name}`).join(", ")}},`,
    )}
  );${when("errors", "\n  await pulso.collectNativeCrashes();")}

  runApp(${screens ? "MaterialApp(navigatorObservers: [pulso.navigatorObserver], home: const Home())" : "const MaterialApp(home: Home())"});${when(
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
    persist = { store.write(it) },${option(
      (names) => `
    modules = setOf(${enumNames(names).replaceAll("PulsoModule", "dev.pulso.shared.PulsoModule")}),`,
    )}
    post = { url, body -> http.postJson(url, body) },
)${when(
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
      code: webInstall(endpoint, publicKey, modules),
    },
    {
      id: "expo",
      label: "React Native, Expo",
      how: tr("From npm, with your storage and app state.", "Desde npm, con tu almacenamiento y el estado de la app."),
      code: expoInstall(endpoint, publicKey, modules),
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
