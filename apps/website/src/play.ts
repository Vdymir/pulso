// The call behind each tap of the sample app, in every SDK. Keep them equal to the public API.
export type Platform = "js" | "swift" | "kotlin" | "flutter" | "kmp";
export type Action = "open" | "workout" | "paywall" | "buy" | "crash";

export const platforms: { id: Platform; name: string }[] = [
  { id: "js", name: "JavaScript" },
  { id: "swift", name: "Swift" },
  { id: "kotlin", name: "Kotlin" },
  { id: "flutter", name: "Flutter" },
  { id: "kmp", name: "Kotlin Multiplatform" },
];

const webhook = "POST /v1/integrations/revenuecat/:appId";
export const snippets: Record<Action, Record<Platform, string>> = {
  open: {
    js: "pulso.markAppReady();",
    swift: "await pulso.markAppReady()",
    kotlin: "pulso.markAppReady()",
    flutter: "pulso.markAppReady();",
    kmp: "pulso.markAppReady()",
  },
  workout: {
    js: 'pulso.track("workout_completed", { minutes: 8 });',
    swift: 'await pulso.track("workout_completed", ["minutes": 8])',
    kotlin: 'pulso.track("workout_completed", mapOf("minutes" to 8))',
    flutter: "pulso.track('workout_completed', {'minutes': 8});",
    kmp: 'pulso.track("workout_completed", buildJsonObject { put("minutes", 8) })',
  },
  paywall: {
    js: 'const variant = useExperiment("new-paywall");',
    swift: 'let variant = await pulso.experiment("new-paywall")',
    kotlin: 'val variant = pulso.experiment("new-paywall").get()',
    flutter: "final variant = pulso.experiment('new-paywall');",
    kmp: 'val variant = pulso.experiment("new-paywall")',
  },
  buy: { js: webhook, swift: webhook, kotlin: webhook, flutter: webhook, kmp: webhook },
  crash: {
    js: 'import "./pulso"; // unhandled errors are captured by default',
    swift: "await pulso.collectNativeCrashes()",
    kotlin: "pulso.installCrashHandler()",
    flutter: "await Pulso.create(publicKey: 'pk_demo', endpoint: 'https://example.invalid', captureUnhandled: true);",
    kmp: "pulso.installCrashHandler()",
  },
};
