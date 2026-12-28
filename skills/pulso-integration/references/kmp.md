# Kotlin Multiplatform (shared code for Android/JVM and iOS)

Artifact `dev.pulso:pulso-multiplatform:0.14.1` from `sdks/kotlin-multiplatform` in the Pulso
checkout. Package `dev.pulso.shared`. Targets: `jvm` (used by Android), `iosArm64`,
`iosSimulatorArm64`. API dependency: `kotlinx-serialization-json` (props are `JsonObject`).

Unlike the Android SDK, the shared client is **synchronous and host-driven**: you supply the HTTP
POST function and the persistence callback, confine the client to one background worker, and
schedule flushing yourself. If the app is Android-only, prefer `android.md`.

## Install

Publish to Maven Local from the Pulso checkout (macOS with JDK 17 and Xcode):

```sh
cd "$PULSO_REPO/sdks/kotlin-multiplatform"
../kotlin/gradlew jvmTest compileKotlinIosSimulatorArm64 compileKotlinIosArm64 publishToMavenLocal
```

```kotlin
// settings.gradle.kts
dependencyResolutionManagement { repositories { mavenLocal(); google(); mavenCentral() } }

// shared/build.gradle.kts
kotlin {
    sourceSets {
        commonMain.dependencies { implementation("dev.pulso:pulso-multiplatform:0.14.1") }
    }
}
```

## Create the client

```kotlin
import dev.pulso.shared.Pulso

// Constructor order is (endpoint, publicKey, platform, ...) — different from the Android SDK.
val pulso = Pulso(
    endpoint = "https://example.invalid",
    publicKey = "pk_demo",
    platform = "ios",                          // or "android"
    restored = store.read(),                   // last snapshot or null
    persist = { snapshot -> store.write(snapshot) }, // must write synchronously; null = clear
    post = { url, body -> http.postJson(url, body) },
)
```

Full signature: `Pulso(endpoint: String, publicKey: String, platform: String, restored: String? = null,
persist: (String?) -> Unit = {}, debug: Boolean = false, excludeScreens: Set<String> = emptySet(),
eventSampleRates: Map<String, Double> = emptyMap(), beforeSend: (JsonObject) -> Boolean = { true },
appVersion: String? = null, buildNumber: String? = null, modules: Set<PulsoModule> = all,
deployment: PulsoDeployment = PulsoDeployment(), post: (String, String) -> String)`.

To record the release and environment of each event, pass
`deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production")`.
Leave out what the app cannot know, such as the `deploymentId` of a store binary. Never guess it.

For an app that only wants part of Pulso, pass `modules`, for example `modules = setOf(PulsoModule.ERRORS)`:
the rest records and requests nothing. Values: `ERRORS`, `ANALYTICS`, `PERFORMANCE`, `FLAGS`, `FEEDBACK` and
`SESSIONS` (crash-free rates without analytics).

`post(url, body)` must be a **synchronous** JSON POST that returns the response body on HTTP 200 and
throws on network or HTTP errors, with redirects disabled. Keep one snapshot per endpoint + key in
private app storage. Example `post` for the JVM/Android side:

```kotlin
import java.net.HttpURLConnection
import java.net.URL

fun postJson(url: String, body: String): String {
    val c = URL(url).openConnection() as HttpURLConnection
    try {
        c.instanceFollowRedirects = false
        c.connectTimeout = 15_000; c.readTimeout = 15_000
        c.requestMethod = "POST"; c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(body.toByteArray()) }
        check(c.responseCode == 200)
        return c.inputStream.bufferedReader().use { it.readText() }
    } finally { c.disconnect() }
}
```

On iOS, implement `post` with a blocking HTTP call that runs on the same background worker
(never the main thread).

## Use it (on the worker)

```kotlin
import dev.pulso.shared.*
import kotlinx.serialization.json.*

pulso.screen("Home")
pulso.track("purchase_tapped", buildJsonObject { put("variant", "v2") })
pulso.identify(user.id)                 // then pulso.refreshFlags() — returns Boolean
val variant = pulso.flag("new-paywall")?.jsonPrimitive?.contentOrNull ?: "control"
pulso.reset()                            // logout
pulso.configureConsent(analytics = true, crashes = true, performance = false)
pulso.setConsent(false)                  // erases queued events and identity
val load = pulso.startScreenLoad("Checkout")      // spans share a W3C trace
val request = pulso.startRequest("GET", "https://api.example.invalid/cart", load)
request.end(200)                                   // add request.headers to the call first
load.end()
```

Typed helpers: copy the generated `SharedEvents.kt` (package `dev.pulso.events`, imports
`dev.pulso.shared.Pulso`) and call `pulso.track_purchase_completed(p_product = "premium", p_price = 9.99)`.

## Flush (host-scheduled)

`flush()` sends **one** batch (up to 50 events) plus pending feedback and returns `false` on failure.
Drain in a loop and retry later with backoff:

```kotlin
while (pulso.pending > 0 && pulso.flush()) { /* drain acknowledged batches */ }
```

On app background call `pulso.background()` (records `session_end`, rotates the session and calls
`flush()` once). The queue keeps the latest 1,000 events.

## Autocapture (opt-in)

Off by default. Platform extension functions in `dev.pulso.shared`; call them once at launch on the
worker. `worker` must run the callbacks it receives on the client's worker (like
`monitorMainThreadHangs`):

```kotlin
// androidMain / jvmMain, in Application.onCreate
val stop = pulso.enableAutocapture(application, worker, screens = true, lifecycle = true)

// iosMain: lifecycle only; iOS screens stay manual
val stop = pulso.enableAutocapture(worker)

stop()  // stops autocapture
```

- Screens (Android): a `screen` event named after the resumed activity's simple class name;
  `excludeScreens` applies and repeated names are skipped.
- Lifecycle: `app_installed {version, build}` or `app_updated {version, build, previousVersion,
previousBuild}` (from `appVersion` and `buildNumber`), then `app_opened {fromBackground: false}`
  (on Android when the first activity starts, on iOS right away); later `app_backgrounded` and
  `app_opened {fromBackground: true}`. On backgrounding it runs `background()` for you. Detection is
  skipped without `appVersion`, and no `app_installed` is sent when `restored` had earlier state.
- Everything needs analytics consent and follows sampling and `beforeSend`, like `track`.

## Surveys

Headless: Pulso delivers the questions and records outcomes, the app draws the UI. Needs analytics
consent; without it `surveys()` is empty, listeners never fire and outcomes are ignored. All calls
are blocking and belong on the worker, like `refreshFlags()`.

```kotlin
val remove = pulso.onSurvey { survey -> showOnMain(survey) }
val available = pulso.surveys()                    // fetches through post when older than 5 minutes
pulso.surveyShown(survey.id)                       // still offered later
pulso.dismissSurvey(survey.id)                     // never offered again
pulso.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Fast"))
remove()
```

A survey with a trigger fires right after `track` of that event when the surveys are fresh;
otherwise the next `flush()` or `surveys()` call fetches them and fires it. Each survey fires at
most once per process. Types and answers match the Android SDK (`PulsoSurveyQuestionType.NPS`, …).
Outcome calls return `Boolean` like `feedback`; they are persisted in the snapshot and sent by
`flush()` (`pendingSurveyResponses`). Throw `PulsoHttpException(status)` from `post` for non-200
responses so rejected outcomes (4xx other than 408 and 429) are dropped instead of retried. For a
429 or 503 use `PulsoHttpException(status, retryAfter)` with the `Retry-After` header in whole
seconds (a `Long?`): `flush()` then returns `false` without sending until it passes (one hour at most).

## Crashes

```kotlin
// iosMain
val uninstall = pulso.installCrashHandler()    // unhandled Kotlin exceptions (setUnhandledExceptionHook)
pulso.collectNativeCrashes(worker)              // MetricKit crashes and hangs, forwarded on worker as delivered

// androidMain / jvmMain
val uninstall = pulso.installCrashHandler()    // Thread default uncaught exception handler
pulso.collectNativeCrashes(context)             // ApplicationExitInfo, Android 11+
```

Both are extension functions in `dev.pulso.shared` defined per platform source set (not in
commonMain). `installCrashHandler()` records the fatal error through `persist` before the previous
handler runs — that is why `persist` must write synchronously — and it is sent on the next launch.
Native reports are forwarded once, need crash consent and are not attributed to a user/session.
On Android, Java exits are skipped while the crash handler is active, ANRs are forwarded with the
main thread of their trace, and MetricKit hangs are forwarded on iOS. Pass `appVersion` and
`buildNumber` to `Pulso(...)` so reports match the exact build. On Android,
`val stop = pulso.monitorMainThreadHangs(worker)` (`import dev.pulso.shared.monitorMainThreadHangs`)
reports a main thread blocked for 2 s or more as a non-fatal `AppHang`.
