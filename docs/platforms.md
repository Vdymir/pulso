# Platform SDKs and typed events

English · [Español](platforms.es.md) · [SDK reference](sdk.md) · [Surveys](surveys.md)

All clients use [Protocol v1](../protocol/README.md). Start with a test app and a public key. Use HTTPS and separate keys for different environments. Open SDK Health in the app dashboard to inspect delivery by client and version. Ingestion counters describe requests reaching the server. Offline queues remain invisible until they connect.

| Target                           | Integration                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| React Native, Expo, web, Node.js | [JavaScript guide](integrations.md)                                                                                             |
| Apple platforms                  | Add the Swift package https://github.com/Vdymir/pulso, from 0.9.0, and import Pulso. Await actor methods.                       |
| Android                          | Include sdks/kotlin as a composite Gradle build. Pass filesDir for persistence and close the client at the end of its lifetime. |
| Flutter mobile                   | Add sdks/flutter as a path dependency. Initialize the binding before Pulso.create and register navigatorObserver.               |
| Kotlin Multiplatform             | [Host adapters for JVM and iOS](../sdks/kotlin-multiplatform/README.md)                                                         |

The Kotlin, Flutter and Kotlin Multiplatform clients are source integrations. See [samples](../examples/README.md) for initialization and lifecycle calls. Swift, Android, Flutter and Kotlin Multiplatform share the JavaScript feature set: sessions, identity, granular consent, redaction, route normalization, sampling, flags and experiments with debug overrides, an event inspector, breadcrumbs and errors, performance spans, offline feedback, headless surveys, RevenueCat identity, subscription changes and purchase wrappers. Send revenue through the server webhook. The visual JavaScript debugger panel is web and React Native only; the other clients expose the same data through inspect. Obtain required consent before initializing tracking. Use reset on logout. Avoid sensitive properties.

Pass `deployment` to every client to record the [release, deployment and environment](deployment-context.md) of each event.

An app that only needs part of Pulso, such as errors, passes [`modules`](modules.md#install-only-what-you-use) when it creates the client.

### Remote config

Remote config is opt-in and separate from experiment flags. Pass the per-app, per-environment `pck_…` key to `PulsoConfig`; clients without this option make no config requests. Values are available from typed actor getters and fall back to local defaults:

```swift
let client = try Pulso(
  publicKey: "pk_demo",
  endpoint: URL(string: "https://example.invalid")!,
  config: PulsoConfig(
    configKey: "pck_demo",
    defaults: ["checkout-new": false, "greeting": "Hello", "max-items": 3, "theme": ["dark": true]]
  )
)

let enabled = await client.configBoolean("checkout-new")
let greeting = await client.configString("greeting")
let maxItems = await client.configNumber("max-items")
let theme = await client.configJSON("theme") as? [String: Bool]
await client.refreshConfig()
```

In Android, the options are parameters of the client. [Flutter](remote-config-flutter.md) and [Kotlin Multiplatform](../sdks/kotlin-multiplatform/README.md#remote-config) have their own guides:

```kotlin
val client = Pulso(
    publicKey = "pk_demo",
    endpoint = "https://example.invalid",
    directory = context.filesDir,
    configKey = "pck_demo",
    configDefaults = mapOf("checkout-new" to false, "greeting" to "Hello"),
)
val enabled = client.getBoolean("checkout-new")
val greeting = client.getString("greeting")
```

## Retries and rate limits

Every client keeps events, feedback and survey outcomes on the device until the server takes them. When it answers 429 or 503 with a `Retry-After` in whole seconds, the client sends nothing from those queues until that time passes, one hour at most. This includes `flush()`, size-triggered and background flushes; `flush()` reports that not everything was sent where it returns a boolean. Sending resumes by itself, except in Kotlin Multiplatform, where your next scheduled `flush()` sends again. Flags and survey fetches are not affected. The pause lives in memory, so a restart clears it, and a missing or invalid value, such as a date, keeps the usual retry schedule.

A custom transport has to pass the header on: Swift as `userInfo["retryAfter"]` of the `URLError`, Kotlin and Kotlin Multiplatform as `PulsoHttpException(status, retryAfter)`. JavaScript and Flutter read it from the response of `fetch` or `http.Client`.

## Crash reports

| Client               | Unhandled exceptions                                                                    | Operating system reports                                                           |
| -------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Swift                | Reported by MetricKit                                                                   | `await client.collectNativeCrashes()` reads MetricKit on iOS 14+ and macOS 12+     |
| Android (Kotlin)     | `client.installCrashHandler()` stores the stack on disk and sends it on the next launch | `client.collectNativeCrashes(context)` reads ApplicationExitInfo on Android 11+    |
| Flutter              | `captureUnhandled: true` in `Pulso.create`                                              | `await client.collectNativeCrashes()` uses the bundled iOS and Android plugin code |
| Kotlin Multiplatform | `installCrashHandler()` on JVM and iOS                                                  | `collectNativeCrashes(worker)` on iOS, `collectNativeCrashes(context)` on Android  |

Call these once at startup. Each report is forwarded once, needs crash consent and is not attributed to the current user or session. Android also forwards ANRs with the main thread of their trace, and MetricKit also forwards hangs. On Android, `client.monitorHangs()` (Kotlin) or `monitorMainThreadHangs(worker)` (KMP) reports a blocked main thread while the app runs. Pass the build number (`buildNumber`) so reports match the exact build; see [ANRs, hangs and native stacks](native-diagnostics.md). MetricKit delivers crash reports shortly after the next launch and hangs up to a day later ([limitations](native-diagnostics.md#limitations)). Android Java crash exits carry no stack; native crash exits on Android 12+ carry the signal and the crashing thread's frames. With the Android crash handler active, Java exits are skipped because the handler already sent the stack. None of these guarantee coverage of every native crash.

## Autocapture

**Reserved names.** Pulso filters properties on `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked` even when autocapture is off. This applies to manual `track` calls too. Only the documented fields survive. If you use these names for custom events, rename them before upgrading and update any funnels and survey triggers that use them. A screen with the same name is unaffected.

Autocapture is off by default. Without it, the clients send exactly what your code records. Turn it on once at launch:

| Client               | Turn it on                                                                              | Screens                                              |
| -------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Swift                | `let stop = await client.enableAutocapture()` (or `[.screens]`, `[.lifecycle]`)         | UIKit view controllers; SwiftUI keeps manual screens |
| Android (Kotlin)     | `val stop = client.enableAutocapture(application, screens = true, lifecycle = true)`    | Resumed activities                                   |
| Flutter              | `final stop = client.enableAutocapture();`                                              | Already recorded by `navigatorObserver`              |
| Kotlin Multiplatform | `enableAutocapture(application, worker)` on Android, `enableAutocapture(worker)` on iOS | Resumed activities on Android; manual on iOS         |

Each call returns a function that stops autocapture.

**Screens** are ordinary `screen` events named after the class without its module or generic arguments: `CheckoutViewController` on iOS, `CheckoutActivity` on Android. `excludeScreens` and the usual route normalization apply, and a screen with the same name as the previous one is skipped. On iOS, container controllers (navigation, tab bar, page and split view controllers), `UIHostingController` and classes outside the app bundle are skipped, so SwiftUI apps keep calling `screen`. Kotlin Multiplatform on iOS captures no screens.

**Lifecycle** events are reserved `track` events:

| Event              | Props                                                  | When                                                                    |
| ------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `app_installed`    | `version`, `build`                                     | First launch with Pulso, before the first `app_opened`                  |
| `app_updated`      | `version`, `build`, `previousVersion`, `previousBuild` | The version or build differs from the one stored at the previous launch |
| `app_opened`       | `fromBackground` (boolean)                             | `false` on the cold start, `true` on each return to the foreground      |
| `app_backgrounded` | none                                                   | The app goes to the background; the client then runs `background()` too |

The clients store the version and build with their other Pulso state. When no version is stored but the client already had state, such as an anonymous ID from an app that used Pulso before autocapture, nothing is sent, so upgrading the SDK never looks like an install. Detection is skipped when the version is unknown: pass `version` (Android), `appVersion` (Flutter, Kotlin Multiplatform) and `buildNumber`; Swift reads `CFBundleShortVersionString` and `CFBundleVersion`. On Android, the cold `app_opened` waits for the first activity, so a process started for background work opens nothing; call `enableAutocapture` in `Application.onCreate`. A configuration change such as a rotation is not a trip to the background. Kotlin Multiplatform hands callbacks to `worker`, which must run them on the client's worker, and detects installs only when the host restores state through `restored` and `persist`.

The values are strings cut to 100 characters, and these events never carry super properties or other props. With lifecycle on, you no longer need to call `background()` yourself. Autocaptured events are analytics: they need analytics consent and follow sampling, `beforeSend`, sessions and `close()` like `track` and `screen`.

## Surveys

[Surveys](surveys.md) are headless: the SDK fetches the surveys a person may see and records outcomes, and the app draws the questions with its own UI.

| Client               | Eligible surveys                               | Trigger listener                                                         | Outcomes                                                                                                         |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Swift                | `await client.surveys()`                       | `let token = await client.onSurvey { … }`, `removeSurveyListener(token)` | `await client.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, answers: ["nps": .number(9)])`          |
| Android (Kotlin)     | `client.surveys().get()` (off the main thread) | `val remove = client.onSurvey { … }`, on the SDK worker thread           | `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`, each a `Future<Boolean>`        |
| Flutter              | `await client.surveys()`                       | `final remove = client.onSurvey((survey) { … })`                         | `await client.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, {'nps': 9})`                            |
| Kotlin Multiplatform | `pulso.surveys()` (blocking, on the worker)    | `val remove = pulso.onSurvey { … }`                                      | `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`, each a `Boolean` like `flush()` |

Answers are keyed by question ID: a whole number for `rating` and `nps`, a string for `single` and `text`, and a list of strings for `multiple`. Each client keeps surveys in memory for 5 minutes and drops them after `identify` or `reset`. A survey that has a trigger opens through the listeners when the app tracks that event, at most once per process. Surveys without a trigger are only returned by `surveys()`. Outcomes go to a persisted outbox that survives restarts. Network errors, 408, 429 and 5xx are retried with the same ID, and any other 4xx drops the outcome. Completed and dismissed surveys are remembered on the device and never offered again; `reset` forgets them. Without analytics consent nothing is fetched, fired or sent. Kotlin Multiplatform has no scheduler of its own: a trigger fires right after `track` when its surveys are fresh, and otherwise at the next `flush()` or `surveys()` call. Custom transports report HTTP errors the same way: Swift with `URLError(.badServerResponse, userInfo: ["status": code])`, and Kotlin and KMP with `PulsoHttpException(code)`. See [Retries and rate limits](#retries-and-rate-limits) to also pass `Retry-After`.

## Share a tracking plan

Edit [events.json](../protocol/events.json). Event and property names must start with a lowercase ASCII letter and contain only lowercase letters, digits or underscores, up to 120 characters. Properties are required and support string, number and boolean. From the repository root run:

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
bun test protocol/events.test.mjs
```

The generator warns on stderr about reserved event names that SDKs send on their own: `campaign_open` (campaign attribution) and the autocapture events `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked`. Ingest keeps only their listed props with the listed types, so it also warns about every other prop and about mismatched types, and suggests a fix. Warnings never change the generated files. Add `--strict` to fail with exit code 1 instead, for example in CI. The catalog lives in [protocol/reserved.mjs](../protocol/reserved.mjs), which also exports `isReservedEvent(name)`.

Pass a registry path and output directory as positional arguments to use your own plan. Generation replaces the five named output files. Copy the matching [generated file](../examples/generated) into your application. For Kotlin use Events.kt for Android or SharedEvents.kt for KMP and import dev.pulso.events.*. The p_ prefix protects parameter names from language keywords. Wire names remain unchanged.

| Language     | Record a purchase event                                                      |
| ------------ | ---------------------------------------------------------------------------- |
| TypeScript   | `track_purchase_completed(client, "premium", 9.99)`                          |
| Swift        | `await client.track_purchase_completed(p_product: "premium", p_price: 9.99)` |
| Kotlin / KMP | `client.track_purchase_completed(p_product = "premium", p_price = 9.99)`     |
| Dart         | `client.track_purchase_completed(p_product: 'premium', p_price: 9.99)`       |

The registry generates client helpers. The ingestion API continues to accept unregistered custom events; [check the plan against stored events](tracking-plan.md) to find drift. CI checks generated files and validates captured SDK requests. Version tags beginning with v also produce downloadable source and npm artifacts. Registry publication is separate.
