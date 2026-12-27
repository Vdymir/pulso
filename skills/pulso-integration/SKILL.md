---
name: pulso-integration
description: Integrates the Pulso self-hosted app analytics SDK into an app - product events, screens, sessions, identity, consent, crash and native crash reporting, feature flags and experiments, performance, feedback, in-app surveys and RevenueCat revenue linking - for web/React, Node.js, React Native, Expo, Swift (iOS/macOS), Android (Kotlin), Flutter and Kotlin Multiplatform. Use when the user wants to add Pulso to an app, set up analytics, crash reporting, feature flags or RevenueCat tracking with Pulso, create a tracking plan or typed events for Pulso, or check that a Pulso integration is sending data.
---

# Pulso integration

Pulso is a self-hosted analytics platform: client SDKs send events with a **public key** (`pk_…`)
to `POST <endpoint>/v1/…`; a dashboard (protected by member sign-in and tokens) shows Overview, Events, Live,
Errors, Performance, Revenue, Flags, SDK health and more. Revenue comes only from RevenueCat
webhooks to the server.

Goal of this skill: a working, privacy-safe integration verified end to end — not just code that
compiles.

## Non-negotiable rules

- **Only the public key goes into the app.** Never put an API token (`pat_…`, `PULSO_API_TOKEN`),
  the admin token (`ADMIN_TOKEN`, `PULSO_ADMIN_TOKEN`), a RevenueCat webhook secret (`rcw_…`) or any
  `sk_…` key in client code, config shipped to clients, or `EXPO_PUBLIC_`/`VITE_`/`NEXT_PUBLIC_`
  variables. API tokens are only for CI (source map uploads, `sourcemaps` scope) and MCP tooling
  (`read` scope), each limited to the app it needs.
- **One client per app process**, created once at startup, shared everywhere.
- HTTPS endpoint (the Swift, Kotlin, Flutter and Kotlin Multiplatform SDKs reject plain http except
  `localhost`/`127.0.0.1`, plus `10.0.2.2` on Android, Flutter and Kotlin Multiplatform).
- No PII in event names/properties; use opaque internal user IDs, never emails. The Pulso server
  also scrubs common personal data by default, but it stores IDs exactly as sent.
- Respect consent: if the app needs opt-in, start with collection off and enable it after consent.
- Follow the existing code style; do not restructure the app. Show the user the diff summary.

## Pulso MCP tools (use when available)

If tools named `pulso_*` are available (Pulso MCP server, see `docs/mcp.md` in the Pulso repo),
prefer them over manual steps:

| Need                                          | Tool (arguments)                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platform guide (cross-check with references/) | `pulso_integration_guide` (`platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter`, `kmp`)                                          |
| Check / generate the tracking plan            | `pulso_validate_tracking_plan` (`plan`), `pulso_generate_typed_events` (`plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp`, `dart`)          |
| Prove the endpoint + key work                 | `pulso_send_test_event` (`publicKey`, `name?`)                                                                                                       |
| Find the app ID                               | `pulso_list_apps`                                                                                                                                    |
| Verify the app's own events arrived           | `pulso_live_events` (`appId`), `pulso_sdk_health` (`appId`)                                                                                          |
| Compare the plan with what the app sends      | `pulso_check_tracking_plan` (`appId`, `plan`, `days?`)                                                                                               |
| After integration                             | `pulso_app_overview`, `pulso_list_issues`, `pulso_list_flags` (`appId`)                                                                              |
| Surveys, experiments, campaigns               | `pulso_list_surveys`, `pulso_survey_results`, `pulso_list_experiments`, `pulso_experiment_results`, `pulso_attribution`, `pulso_campaign_conversion` |

The `pulso_list_*`, `pulso_live_events`, `pulso_sdk_health`, `pulso_app_overview` and `pulso_check_tracking_plan` tools exist
only when the MCP server has an API token (`PULSO_API_TOKEN`, `read` scope); that token stays in the
agent's environment and must never be copied into the app. `pulso_create_draft_survey` and `pulso_stop_survey` exist only
when the server also has `PULSO_MCP_WRITES=1`; call them only when the user asked for that change, with `confirm: true`. If a tool is missing, use the manual steps below (curl, dashboard).

## Workflow

Copy this checklist into your notes and tick items as you go:

```
- [ ] 1 Detect platform(s)          - [ ] 7 Identity (identify/reset)
- [ ] 2 Endpoint + public key       - [ ] 8 Tracking plan + typed events
- [ ] 3 Locate Pulso checkout       - [ ] 9 Crashes (+ native crashes)
- [ ] 4 Install SDK                 - [ ] 10 RevenueCat (if used)
- [ ] 5 Init once + consent         - [ ] 11 Flush on background
- [ ] 6 Screens / navigation        - [ ] 12 Verify in Live + SDK health
```

### 1. Detect the platform

Run `node <skill-dir>/scripts/detect_platform.mjs <project-dir>` (add `--json` for machine output),
or inspect manually:

| Evidence                                                 | Platform             | Reference                                               |
| -------------------------------------------------------- | -------------------- | ------------------------------------------------------- |
| `package.json` with `expo` + `expo-router`               | Expo Router          | [expo-react-native.md](references/expo-react-native.md) |
| `package.json` with `expo` or `react-native`             | React Native / Expo  | [expo-react-native.md](references/expo-react-native.md) |
| `package.json` with `react`/`next`/`vite`, or plain Node | Web / Node.js        | [javascript.md](references/javascript.md)               |
| `pubspec.yaml` with `flutter`                            | Flutter              | [flutter.md](references/flutter.md)                     |
| `build.gradle(.kts)` with `kotlin("multiplatform")`      | Kotlin Multiplatform | [kmp.md](references/kmp.md)                             |
| `build.gradle(.kts)` with `com.android.application`      | Android              | [android.md](references/android.md)                     |
| `Package.swift`, `*.xcodeproj`, `*.xcworkspace`          | Swift                | [swift.md](references/swift.md)                         |

`ios/` and `android/` folders inside React Native or Flutter projects are host shells: use the
JS/Flutter SDK, not Swift/Kotlin. In a KMP repo, the shared module uses `kmp.md`; an Android-only
app module may use `android.md`. Read **only** the reference file(s) you need.

### 2. Get the endpoint and public key

Ask the user (or use `pulso_list_apps` if available) for:

- the server URL, e.g. `https://example.invalid` (local dev server: `http://localhost:4318`);
- the app's public key `pk_…` from the dashboard: **New app** creates one; it is shown in
  **Settings**. Use a separate Pulso app/key per environment (dev/staging/prod).

Put them in the project's existing config mechanism (env vars, xcconfig, `BuildConfig`,
`--dart-define`), not hard-coded secrets files. A public key is not a secret, but keep it per
environment. If the user only has a dashboard login or token, explain they must create an app to get a `pk_`.

### 3. Locate the Pulso checkout

The JavaScript packages are on npm (`@vdymirlabs/pulso*`), so web, React Native and Expo apps
don't need a checkout. Swift apps don't either: they add the package by its URL,
`https://github.com/Vdymir/pulso`. Kotlin/Flutter/KMP are source integrations: ask for the path of
the Pulso repository, use it as `PULSO_REPO` and add the SDK as a local path dependency. The typed
event generator also runs from the checkout. Details per platform in the reference file.

### 4–5. Install, initialize once, consent

Follow the reference file exactly: install, create the client in the app's startup path (module
singleton, `Application.onCreate`, SwiftUI `App`, Flutter `main()`), and wire consent:

- JS: `consent: { analytics, performance, crashes }` option + `setConsent({...})`.
- Swift / Kotlin / KMP: `configureConsent(analytics:crashes:performance:)` / `setConsent(Bool)`.
- Flutter: `Pulso.create(consent: false)` then `configureConsent(...)` / `setConsent(true)`.

If the app only wants part of Pulso, such as errors, install or pass only those modules (see the reference
file) and choose the same ones in the dashboard, under **Settings → Modules**.

Native SDKs persist consent and default to **all granted**; if the app requires opt-in, set it off
before tracking anything. To send nothing at all before consent, delay creating the client.

### 6. Screens and navigation

| Platform         | Mechanism                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------- |
| Expo Router      | `PulsoProvider` from `@vdymirlabs/pulso-expo` at the root layout (auto screens + durations) |
| React (web)      | `useScreen("Name")`, `pulso.screen(pathname)` on route change, or opt-in `autocapture`      |
| React Navigation | `pulso.screen(route.name)` in `NavigationContainer.onStateChange`                           |
| Swift            | `await pulso.screen("Name")` in `.task`/`.onAppear`                                         |
| Android          | `pulso.screen("Name")` per destination/activity                                             |
| Flutter          | `navigatorObservers: [pulso.navigatorObserver]` (named routes only)                         |

Use route templates, not raw URLs with IDs. Numeric/UUID segments are normalized to `[id]`.
Never track the same screen both automatically and manually. Autocapture is opt-in: ask before
turning it on (see `references/javascript.md` for the web and `references/expo-react-native.md` for
lifecycle events).

### 7. Identity

On login: `identify(userId)` with an opaque internal ID (JS: `await pulso.identify(id)`, which
also refreshes flags; native SDKs: call `refreshFlags()` after `identify`). On logout: `reset()`
(new anonymous ID and session). Use the same ID as `Purchases.logIn` when RevenueCat is present.

### 8. Tracking plan and typed events

Agree on a small plan with the user, write `events.json`, generate helpers with
`node "$PULSO_REPO/protocol/events.mjs" <registry> <outDir>` (or the MCP tools), and replace
stringly-typed calls. Rules, generated file per platform and CI check:
[tracking-plan.md](references/tracking-plan.md).

### 9. Crashes

| Client         | Unhandled errors                                 | OS crash reports (call once at startup)                                                      |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| JS / RN / Expo | automatic (`captureUnhandled` on by default)     | `nativeCrashes()` from `@vdymirlabs/pulso-native` in `integrations` (dev build, not Expo Go) |
| Swift          | MetricKit only                                   | `await pulso.collectNativeCrashes()`                                                         |
| Android        | `pulso.installCrashHandler()` (needs `filesDir`) | `pulso.collectNativeCrashes(context)` (`import dev.pulso.collectNativeCrashes`)              |
| Flutter        | `captureUnhandled: true` in `Pulso.create`       | `await pulso.collectNativeCrashes()`                                                         |
| KMP            | `installCrashHandler()` (JVM, iOS)               | `collectNativeCrashes()` iOS / `collectNativeCrashes(context)` Android                       |

OS reports need crash consent, are forwarded once, are not attributed to the current user or
session, and arrive late on iOS (MetricKit). They include Android ANRs and MetricKit hangs. On
Android also start `val stop = pulso.monitorHangs()` (`import dev.pulso.monitorHangs`; KMP:
`monitorMainThreadHangs(worker)`) to report a blocked main thread. Always pass the build number
(`buildNumber`, `app.buildNumber` in JS) so reports match the exact build. Add breadcrumbs for key actions and
`captureException` in existing catch blocks that swallow errors. For JS, set up source map upload
in CI with `PULSO_API_TOKEN` from CI secrets: an API token with only the `sourcemaps` scope.

### 10. RevenueCat

Only if the app uses RevenueCat. Two parts: (a) the user configures the webhook in RevenueCat
with the URL and authorization header from Pulso **Settings** — this is the only revenue source;
(b) the app links identity and subscription state (`revenueCat({ purchases })` integration in JS,
`updateSubscription(...)` in native SDKs) and wraps purchase flows with `commerce`. See
[revenuecat.md](references/revenuecat.md).

### 10b. Surveys (only if the user wants in-app surveys)

Surveys are headless: they are created in the dashboard, and the app draws them with its own
components. They need analytics consent. Listen for surveys whose trigger event was tracked, report
when one is on screen, then record the outcome:

| Client     | Listen                                             | Outcome                                                                                                |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| JS / React | `pulso.onSurvey(fn)` or `useSurvey()`              | `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, { nps: 9 })`                               |
| Swift      | `let token = await pulso.onSurvey { survey in … }` | `await pulso.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, answers: ["nps": .number(9)])` |
| Android    | `val stop = pulso.onSurvey { survey -> … }`        | `pulso.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`                  |
| Flutter    | `final stop = pulso.onSurvey((survey) { … });`     | `await pulso.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, {'nps': 9})`                   |
| KMP        | `val stop = pulso.onSurvey { survey -> … }`        | `pulso.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`                  |

`surveys()` lists every survey the person may see, including those without a trigger. Answers are
keyed by question ID: a whole number for `rating` and `nps`, a string for `single` and `text`, a
list of choices for `multiple`. Swift listeners run on the client actor and Android listeners on
the SDK's worker thread: switch to the main thread before touching the UI. Details: `docs/surveys.md` in the Pulso repo.
For React on the web, if the user wants a ready-made card instead of their own components, render
`<PulsoSurvey />` from `@vdymirlabs/pulso-react/surveys` once inside `PulsoProvider` (`locale="es"` for
Spanish); it records the outcomes itself. Details: `docs/survey-ui-react.md`.

### 11. Flush on background

- JS web: automatic (`visibilitychange`, keepalive). React Native: pass `appState: AppState`
  (`createExpoPulso` does it). Node/CLI/serverless: `await pulso.flush(); pulso.close()` before exit.
- Swift: `await pulso.background()` when `scenePhase` becomes `.background`.
- Android: `pulso.background()` in `onStop` / `ProcessLifecycleOwner`.
- Flutter: automatic with `observe: true` (default).
- KMP: `pulso.background()`, and schedule `flush()` yourself on a background worker.

### 12. Verify end to end

1. Build and run the app (simulator/emulator is fine). Trigger a screen and a planned event; call
   `flush()` once to skip the batching delay.
2. With MCP: `pulso_send_test_event` (connectivity + key), then `pulso_live_events` to see the app's
   own events and `pulso_sdk_health` to see the SDK name/version and accepted vs rejected counts.
   The test event reports as SDK `pulso-mcp`; the app's own SDK must appear as a separate row.
3. Without MCP, test the key and endpoint:
   ```sh
   curl -sS -X POST "$PULSO_ENDPOINT/v1/ingest?key=$PULSO_PUBLIC_KEY" \
     -d "{\"events\":[{\"kind\":\"track\",\"name\":\"pulso_test\",\"id\":\"$(uuidgen)\",\"ts\":$(date +%s)000}]}"
   # expect {"accepted":1,"rejected":0}
   ```
   Then ask the user to open the app in the dashboard: **Live** (latest 50 events, refreshes every
   3 s) should show the screen and events; **SDK health** should list `pulso-js`, `pulso-swift`,
   `pulso-kotlin`, `pulso-flutter` or `pulso-kmp` with a recent "Last batch", "Protocol v1" and 0 rejected.
   Crashes appear under **Errors**; flags under **Flags**.
4. Report to the user what was integrated, where, which events exist, and what remains manual
   (RevenueCat webhook, consent UI copy, source map CI step).

## Common pitfalls

- Creating the client inside a component/render or per screen → duplicate sessions and handlers.
- Two root providers, or provider auto-tracking plus manual `screen()` → doubled screen views.
- Admin token or `rcw_` header shipped in the app, or a secret used as the public key. JS refuses
  `sk_`, `pat_`, `rcw_` and `Bearer ` values: it logs `[pulso] disabled:` and returns a disabled
  client. Swift, Kotlin, Flutter and Kotlin Multiplatform throw for any key without `pk_`.
- `localhost` endpoint on a physical device, or plain http in release builds.
- Kotlin: forgetting `directory = filesDir` (no persistence, crash handler is a no-op), forgetting
  `import dev.pulso.collectNativeCrashes`, calling `Future.get()` on the main thread, or `close()`
  in an Activity that is not the end of the client's lifetime.
- Swift: forgetting `await` (actor), using `try!` without a fallback, expecting flags right after
  `identify` without `refreshFlags()`.
- Flutter: not calling `WidgetsFlutterBinding.ensureInitialized()` first; unnamed routes (no screen
  views); not passing `appVersion` (release-based metrics stay empty).
- Expo: expecting `@vdymirlabs/pulso-native` to work in Expo Go; forgetting the native rebuild.
- KMP: async `post` or `persist` (both must be synchronous); calling it from the main thread;
  expecting automatic flushing.
- Expecting revenue from client events — revenue requires the RevenueCat webhook.
- Tracking emails, names or free text; dynamic event names (`clicked_${id}`) that explode cardinality.
- Not awaiting `identify()` (JS) before tracking for a newly logged-in user; not calling `reset()`
  on logout (next user inherits the previous identity).
