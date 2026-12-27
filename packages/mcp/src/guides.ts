// Integration steps per platform, condensed from docs/*.md, examples/ and the SDK sources.
// Keep signatures in sync with sdks/* and packages/sdk when their public APIs change.

export const platforms = ["web", "react-native", "expo", "swift", "android", "flutter", "kmp"] as const;
export type Platform = (typeof platforms)[number];

type Step = { title: string; text: string; code?: string; lang?: string };
type Guide = { name: string; summary: string; steps: Step[] };

const cliInit = `# In your app directory. --test sends a real pulso_test event.
npx @vdymirlabs/pulso-cli init --test`;

const jsTrack = `pulso.screen("Home");
pulso.track("workout_completed", { minutes: 32 });
await pulso.identify(user.id); // opaque internal ID, never an email
pulso.reset(); // on sign-out`;

const jsConsent = `const pulso = createPulso({
  endpoint, publicKey,
  consent: { analytics: false, performance: false, crashes: false }, // persisted choice from your app
});
pulso.setConsent({ analytics: true, performance: true, crashes: true });`;

const guides: Record<Platform, Guide> = {
  web: {
    name: "Web (browser, React)",
    summary: "@vdymirlabs/pulso has no runtime dependencies. Create one client per app outside your UI.",
    steps: [
      {
        title: "Install",
        text: "Run the CLI from your app. It installs @vdymirlabs/pulso from npm and creates pulso.ts. If the app only needs some modules, add --only, for example --only errors (@vdymirlabs/pulso-errors) or --only errors,flags.",
        code: cliInit,
        lang: "sh",
      },
      {
        title: "Initialize",
        text: "A missing endpoint or public key, a secret instead of the public key (sk_, pat_, rcw_ or Bearer …) or enabled: false returns a disabled client. Use React bindings from @vdymirlabs/pulso/react.",
        code: `import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider } from "@vdymirlabs/pulso/react";

export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
  performance: { instrumentFetch: true },
});

export const Root = () => (
  <PulsoProvider client={pulso}>
    <PulsoErrorBoundary fallback={({ reset }) => <button onClick={reset}>Retry</button>}>
      <App />
    </PulsoErrorBoundary>
  </PulsoProvider>
);`,
        lang: "tsx",
      },
      {
        title: "Track",
        text: "Use template screen names and opaque user IDs. In React, useScreen and useTrack wrap the same calls.",
        code: jsTrack,
        lang: "ts",
      },
      {
        title: "Consent",
        text: "Revoking a category removes its queued events. Performance requires analytics. Defer client creation to prevent all activity before consent.",
        code: jsConsent,
        lang: "ts",
      },
      {
        title: "Errors and crashes",
        text: "Unhandled errors and rejections are captured by default (captureUnhandled). Report handled errors explicitly. Upload flat v3 source maps from CI with the CLI upload-map command and PULSO_API_TOKEN, an API token with only the sourcemaps scope.",
        code: `try { await sync(); } catch (error) { pulso.captureException(error, { tags: { job: "sync" } }); }`,
        lang: "ts",
      },
      {
        title: "Flush and lifecycle",
        text: "The browser integration attempts a keepalive flush when the page becomes hidden. Await flush before close in short-lived contexts.",
        code: `await pulso.flush();\npulso.close();`,
        lang: "ts",
      },
    ],
  },
  "react-native": {
    name: "React Native (without Expo Router)",
    summary: "Use @vdymirlabs/pulso with explicit storage, AppState and build information.",
    steps: [
      {
        title: "Install",
        text: "Run the CLI from your app. It installs @vdymirlabs/pulso from npm. Install @react-native-async-storage/async-storage (or use mmkvStorage).",
        code: cliInit,
        lang: "sh",
      },
      {
        title: "Initialize",
        text: "Pass appState so sessions follow foreground and background transitions.",
        code: `import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform } from "react-native";
import { createPulso } from "@vdymirlabs/pulso";
import { nativeCrashes, nativeLaunch } from "@vdymirlabs/pulso-native";

export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  storage: AsyncStorage, // mmkvStorage(mmkv) is safer for fatal errors
  appState: AppState,
  app: { version: "1.4.0", buildNumber: "42", platform: Platform.OS },
  launch: nativeLaunch(), // optional: app.start counts from the start of the process
  integrations: [nativeCrashes()], // optional, requires Expo Modules in the native build
});`,
        lang: "ts",
      },
      {
        title: "Track",
        text: "Call screen on navigation and markAppReady when the first useful screen renders.",
        code: jsTrack + "\npulso.markAppReady();",
        lang: "ts",
      },
      { title: "Consent", text: "Persist consent in your app and pass it at initialization.", code: jsConsent, lang: "ts" },
      {
        title: "Errors and crashes",
        text: "Unhandled JS errors are captured through ErrorUtils, and promise rejections on Hermes. nativeCrashes() from @vdymirlabs/pulso-native forwards Android 11+ exit reasons and ANRs and iOS MetricKit crashes and hangs once, with crash consent, outside the current session. Not available in Expo Go.",
        code: `pulso.captureException(error, { tags: { screen: "checkout" } });`,
        lang: "ts",
      },
      {
        title: "Flush and lifecycle",
        text: "AppState transitions end sessions and flush automatically. Flush explicitly before critical exits.",
        code: `await pulso.flush();`,
        lang: "ts",
      },
    ],
  },
  expo: {
    name: "Expo Router",
    summary:
      "@vdymirlabs/pulso-expo adds automatic screens, startup, network, install and open tracking on top of @vdymirlabs/pulso.",
    steps: [
      {
        title: "Install",
        text: "Run the CLI from your app. It installs the packages from npm and the native dependencies through Expo, and creates pulso.ts.",
        code: cliInit,
        lang: "sh",
      },
      {
        title: "Initialize",
        text: "Mount exactly one root provider so screens are not tracked twice.",
        code: `// pulso.ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";
import { nativeCrashes } from "@vdymirlabs/pulso-native";

export const pulso = createExpoPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  debug: __DEV__,
  integrations: [nativeCrashes()], // optional, needs a development or production build
});

// app/_layout.tsx
import { Stack } from "expo-router";
import { PulsoProvider } from "@vdymirlabs/pulso-expo";
import { pulso } from "../pulso";

export default function Layout() {
  return <PulsoProvider client={pulso}><Stack /></PulsoProvider>;
}`,
        lang: "tsx",
      },
      {
        title: "Track",
        text: "Expo Router screens are tracked automatically with template routes such as /users/[id]. Use excludeScreens for sensitive routes.",
        code: `pulso.track("paywall_viewed", { source: "home" });\nawait pulso.identify(user.id);\npulso.reset(); // on sign-out`,
        lang: "ts",
      },
      {
        title: "Consent",
        text: "Pass the stored choice at creation and update it later.",
        code: jsConsent.replace("createPulso", "createExpoPulso"),
        lang: "ts",
      },
      {
        title: "Errors and crashes",
        text: "JS errors are captured automatically. Install @vdymirlabs/pulso-native, add nativeCrashes() and rebuild with Expo Modules (not Expo Go). Upload Hermes source maps from CI with the CLI and PULSO_API_TOKEN (sourcemaps scope only), using updateId as the release for OTA bundles.",
        code: `npx @vdymirlabs/pulso-cli upload-map --endpoint https://example.invalid \\
  --app APP_ID --release VERSION_OR_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map`,
        lang: "sh",
      },
      {
        title: "Flush and lifecycle",
        text: "The provider wires AppState; backgrounding ends the session and flushes. Mount <PulsoDebugger client={pulso} /> from @vdymirlabs/pulso-expo/debugger.js only in debug builds.",
        code: `await pulso.flush();`,
        lang: "ts",
      },
    ],
  },
  swift: {
    name: "Swift (iOS 15+, macOS 12+, tvOS, watchOS)",
    summary: "Pulso is an actor: await every method. The endpoint must be HTTPS (http only for localhost).",
    steps: [
      {
        title: "Install",
        text: "In Xcode, choose File > Add Package Dependencies, enter https://github.com/Vdymir/pulso and link the Pulso product, or in Package.swift:",
        code: `.package(url: "https://github.com/Vdymir/pulso", from: "0.9.0"),
// target dependencies:
.product(name: "Pulso", package: "pulso")`,
        lang: "swift",
      },
      {
        title: "Initialize",
        text: "The initializer throws for keys without the pk_ prefix or insecure endpoints. Create one instance for the app. If it only needs some modules, pass them, for example modules: [.errors].",
        code: `import Pulso

let client = try Pulso(publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!)`,
        lang: "swift",
      },
      {
        title: "Track",
        text: "Properties are [String: Any].",
        code: `await client.screen("Home")\nawait client.track("purchase_completed", ["product": "premium", "price": 9.99])\nawait client.identify("user-123")\nawait client.reset() // on sign-out`,
        lang: "swift",
      },
      {
        title: "Consent",
        text: "Consent is persisted per public key and defaults to granted. Revoking analytics clears identity and queued events.",
        code: `await client.configureConsent(analytics: true, crashes: true, performance: false)\nawait client.setConsent(false) // revoke everything`,
        lang: "swift",
      },
      {
        title: "Errors and crashes",
        text: "collectNativeCrashes() subscribes to MetricKit on iOS 14+ and macOS 12+ and forwards crashes and hangs once, with crash consent, outside the current session. MetricKit delivers late. Report handled errors with captureException.",
        code: `.task { await client.collectNativeCrashes() }\n\ndo { try await sync() } catch { await client.captureException(error) }`,
        lang: "swift",
      },
      {
        title: "Flush and lifecycle",
        text: "background() records session_end, rotates the session and flushes. Call close() when the client is no longer needed.",
        code: `.onChange(of: phase) { value in
  if value == .background { Task { await client.background() } }
}
await client.flush()`,
        lang: "swift",
      },
    ],
  },
  android: {
    name: "Android (Kotlin)",
    summary:
      "dev.pulso:pulso-kotlin is a composite Gradle build. Pass filesDir for persistence and close the client at the end of its lifetime.",
    steps: [
      {
        title: "Install",
        text: "Include the SDK build and add the dependency. Declare the INTERNET permission.",
        code: `// settings.gradle.kts
includeBuild("../pulso/sdks/kotlin")
// app/build.gradle.kts
dependencies { implementation("dev.pulso:pulso-kotlin:0.12.0") }
// AndroidManifest.xml
<uses-permission android:name="android.permission.INTERNET"/>`,
        lang: "kotlin",
      },
      {
        title: "Initialize",
        text: "Create one client. Work runs on a single background thread. Pass version and buildNumber (enable buildConfig) so crash reports match the exact build. If the app only needs some modules, pass them, for example modules = setOf(PulsoModule.ERRORS).",
        code: `import dev.pulso.Pulso
import dev.pulso.collectNativeCrashes
import dev.pulso.monitorHangs

private val client by lazy {
    Pulso("pk_demo", "https://example.invalid", filesDir,
        version = BuildConfig.VERSION_NAME, buildNumber = BuildConfig.VERSION_CODE.toString())
}`,
        lang: "kotlin",
      },
      {
        title: "Track",
        text: "Properties are Map<String, Any?>.",
        code: `client.screen("Home")\nclient.track("purchase_completed", mapOf("product" to "premium", "price" to 9.99))\nclient.identify("user-123")\nclient.reset() // on sign-out`,
        lang: "kotlin",
      },
      {
        title: "Consent",
        text: "Null arguments keep the current value. Revoking analytics clears identity and queued events.",
        code: `client.configureConsent(analytics = true, crashes = true, performance = false)\nclient.setConsent(false)`,
        lang: "kotlin",
      },
      {
        title: "Errors and crashes",
        text: "installCrashHandler() stores uncaught exception stacks on disk and sends them on the next launch; it returns an uninstaller. collectNativeCrashes(context) reads ApplicationExitInfo on Android 11+: crashes without stacks (Java exits are skipped while the handler is active) and ANRs with the main thread. monitorHangs() reports a blocked main thread and returns a stop function. Call them once at startup.",
        code: `override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    uninstall = client.installCrashHandler()
    client.collectNativeCrashes(this)
    stopHangs = client.monitorHangs()
}
// handled errors
client.captureException(error)`,
        lang: "kotlin",
      },
      {
        title: "Flush and lifecycle",
        text: "background() ends the session and flushes. flush() returns Future<Boolean>.",
        code: `override fun onStop() { client.background(); super.onStop() }
override fun onDestroy() { uninstall(); client.close(); super.onDestroy() }`,
        lang: "kotlin",
      },
    ],
  },
  flutter: {
    name: "Flutter (iOS and Android)",
    summary: "pulso_sdk is a Flutter plugin with bundled native crash collection.",
    steps: [
      {
        title: "Install",
        text: "Add sdks/flutter as a path dependency. Add the INTERNET permission to the Android release manifest.",
        code: `dependencies:\n  pulso_sdk:\n    path: ../pulso/sdks/flutter`,
        lang: "yaml",
      },
      {
        title: "Initialize",
        text: "Initialize the binding before Pulso.create and register navigatorObserver for screen tracking. If the app only needs some modules, pass them, for example modules: {PulsoModule.errors}.",
        code: `import 'package:pulso_sdk/pulso_sdk.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(
    publicKey: 'pk_demo',
    endpoint: 'https://example.invalid',
    captureUnhandled: true,
  );
  await client.collectNativeCrashes();
  runApp(MaterialApp(navigatorObservers: [client.navigatorObserver], home: const Home()));
}`,
        lang: "dart",
      },
      {
        title: "Track",
        text: "Properties are Map<String, dynamic>.",
        code: `client.track('purchase_completed', {'product': 'premium', 'price': 9.99});\nclient.screen('Home');\nclient.identify('user-123');\nclient.reset(); // on sign-out`,
        lang: "dart",
      },
      {
        title: "Consent",
        text: "Pass consent: false to Pulso.create to start revoked, then update granularly.",
        code: `client.configureConsent(analytics: true, crashes: true, performance: false);\nclient.setConsent(false);`,
        lang: "dart",
      },
      {
        title: "Errors and crashes",
        text: "captureUnhandled: true records Flutter and platform dispatcher errors. collectNativeCrashes() forwards iOS MetricKit crashes and hangs and Android 11+ exits and ANRs once, with crash consent, outside the current session.",
        code: `final forwarded = await client.collectNativeCrashes();`,
        lang: "dart",
      },
      {
        title: "Flush and lifecycle",
        text: "With observe: true (default) the client ends the session and flushes when the app is paused.",
        code: `await client.flush();\nclient.close();`,
        lang: "dart",
      },
    ],
  },
  kmp: {
    name: "Kotlin Multiplatform (JVM/Android and iOS)",
    summary: "dev.pulso.shared.Pulso runs on one background worker. The host supplies HTTP, storage and flush scheduling.",
    steps: [
      {
        title: "Install",
        text: "From sdks/kotlin-multiplatform on macOS with JDK 17 and Xcode, publish to Maven Local, then depend on it from commonMain with mavenLocal() enabled.",
        code: `../kotlin/gradlew jvmTest compileKotlinIosSimulatorArm64 compileKotlinIosArm64 publishToMavenLocal
// commonMain dependencies
implementation("dev.pulso:pulso-multiplatform:0.12.0")`,
        lang: "kotlin",
      },
      {
        title: "Initialize",
        text: "Note the argument order: endpoint, then public key, then platform. post must be a synchronous JSON POST that returns the response text and throws on network or HTTP errors, without following redirects. persist must write synchronously. If the app only needs some modules, pass them, for example modules = setOf(PulsoModule.ERRORS).",
        code: `val pulso = dev.pulso.shared.Pulso("https://example.invalid", "pk_demo", "ios",
    restored = store.read(), persist = { store.write(it) },
    post = { url, body -> http.postJson(url, body) })`,
        lang: "kotlin",
      },
      {
        title: "Track",
        text: "Properties are kotlinx.serialization JsonObject.",
        code: `pulso.screen("Home")\npulso.track("purchase_completed", buildJsonObject { put("product", "premium"); put("price", 9.99) })\npulso.identify("user-123")\npulso.reset() // on sign-out`,
        lang: "kotlin",
      },
      {
        title: "Consent",
        text: "setConsent(false) erases queued events and identity.",
        code: `pulso.configureConsent(analytics = true, crashes = true, performance = false)\npulso.setConsent(false)`,
        lang: "kotlin",
      },
      {
        title: "Errors and crashes",
        text: "installCrashHandler() records unhandled Kotlin exceptions on JVM and iOS through persist and sends them on the next launch. collectNativeCrashes(worker) forwards MetricKit on iOS as it delivers reports, on the client's worker; collectNativeCrashes(context) forwards ApplicationExitInfo crashes and ANRs on Android 11+.",
        code: `import dev.pulso.shared.installCrashHandler
import dev.pulso.shared.collectNativeCrashes

val uninstall = pulso.installCrashHandler()
pulso.collectNativeCrashes()          // iOS
pulso.collectNativeCrashes(context)   // Android`,
        lang: "kotlin",
      },
      {
        title: "Flush and lifecycle",
        text: "The host schedules flushing and retries; the queue keeps the latest 1,000 events. background() ends the session and flushes.",
        code: `while (pulso.pending > 0 && pulso.flush()) { /* drain acknowledged batches */ }
pulso.background() // when the app goes to the background
pulso.close()`,
        lang: "kotlin",
      },
    ],
  },
};

const common = `## Rules for every platform
- Use only the public key (pk_…) in apps. Never embed an API token (pat_…) or the admin token.
- Use HTTPS endpoints reachable from the device, and separate apps/keys per environment.
- Use opaque internal user IDs, template screen names and no sensitive properties.
- Obtain required consent before tracking. Call reset() on sign-out.
- Verify delivery in the dashboard (Live and SDK Health) or with the pulso_send_test_event tool.
- Share event names through a tracking plan: pulso_validate_tracking_plan and pulso_generate_typed_events.`;

export function integrationGuide(platform: Platform): string {
  const g = guides[platform];
  const steps = g.steps.map((s, i) => {
    const code = s.code ? `\n\n\`\`\`${s.lang ?? ""}\n${s.code}\n\`\`\`` : "";
    return `## ${i + 1}. ${s.title}\n\n${s.text}${code}`;
  });
  return [`# Pulso integration: ${g.name}`, g.summary, ...steps, common].join("\n\n");
}
