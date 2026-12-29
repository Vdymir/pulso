# Android (Kotlin / Java)

Artifact `dev.pulso:pulso-kotlin:0.15.0` built from `sdks/kotlin` in the Pulso checkout (plain JVM
library, JDK 17 toolchain; it uses Android's bundled `org.json`). Package `dev.pulso`. Most calls are
fire-and-forget on a single background worker; getters return `java.util.concurrent.Future`.

## Install (Gradle composite build)

```kotlin
// settings.gradle.kts
includeBuild("../pulso/sdks/kotlin")  // path to the Pulso checkout

// app/build.gradle.kts
dependencies {
    implementation("dev.pulso:pulso-kotlin:0.15.0")
}
```

```xml
<!-- AndroidManifest.xml -->
<uses-permission android:name="android.permission.INTERNET"/>
```

## Initialize once (Application class)

```kotlin
import android.app.Application
import dev.pulso.Pulso
import dev.pulso.collectNativeCrashes   // extension function: import it explicitly

class App : Application() {
    lateinit var pulso: Pulso
        private set

    override fun onCreate() {
        super.onCreate()
        pulso = Pulso(
            publicKey = "pk_demo",
            endpoint = "https://example.invalid",
            directory = filesDir,              // persistence + crash file; required for installCrashHandler
            version = BuildConfig.VERSION_NAME,
            debug = BuildConfig.DEBUG,
        )
        pulso.installCrashHandler()             // returns an uninstaller () -> Unit
        pulso.collectNativeCrashes(this)        // ApplicationExitInfo on Android 11+
    }
}
```

Register `android:name=".App"` on `<application>`. Constructor:
`Pulso(publicKey: String, endpoint: String, directory: File? = null, platform: String = "android",
version: String? = null, debug: Boolean = false, excludeScreens: Set<String> = emptySet(),
eventSampleRates: Map<String, Double> = emptyMap(), beforeSend: (JSONObject) -> Boolean = { true }, buildNumber: String? = null,
modules: Set<PulsoModule> = all, deployment: PulsoDeployment = PulsoDeployment(), send: Sender = ::postJson)`.
It throws `IllegalArgumentException` unless the key starts with `pk_` and the endpoint is https
(http only for `localhost`, `127.0.0.1`, `10.0.2.2`). Without `directory` nothing is persisted.
`BuildConfig` requires `buildFeatures { buildConfig = true }`; otherwise pass the version string.

To record the release and environment of each event, pass
`deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production")`.
Leave out what the app cannot know, such as the `deploymentId` of a store binary. Never guess it.

For an app that only wants part of Pulso, pass `modules`, for example `modules = setOf(PulsoModule.ERRORS)`:
the rest records and requests nothing. Values: `ERRORS`, `ANALYTICS`, `PERFORMANCE`, `FLAGS`, `FEEDBACK` and
`SESSIONS` (crash-free rates without analytics).

Single-activity minimal form (from the sample app):

```kotlin
class MainActivity : ComponentActivity() {
    private val client by lazy { Pulso("pk_demo", "https://example.invalid", filesDir) }
    private var uninstall: () -> Unit = {}
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        uninstall = client.installCrashHandler()
        client.collectNativeCrashes(this)
        client.screen("Home")
        setContent { Button(onClick = { client.track("demo_tap"); client.flush() }) { Text("Send demo event") } }
    }
    override fun onStop() { client.background(); super.onStop() }
    override fun onDestroy() { uninstall(); client.close(); super.onDestroy() }
}
```

## Flush on background

Events drain every 15 s. Call `pulso.background()` when the app goes to background: it records
`session_end`, rotates the session and drains the queue. App-wide with
`androidx.lifecycle:lifecycle-process`:

```kotlin
ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStop(owner: LifecycleOwner) { pulso.background() }
})
```

With lifecycle autocapture on (below), the SDK calls `background()` itself; skip the observer.

`pulso.flush()` returns `Future<Boolean>`; never call `.get()` on the main thread.
`close()` shuts the worker down — only at the very end of the client's lifetime.

## Autocapture (opt-in)

Off by default. Turn it on in `Application.onCreate`, after creating the client:

```kotlin
import dev.pulso.enableAutocapture   // extension function: import it explicitly

val stop = pulso.enableAutocapture(this, screens = true, lifecycle = true)  // this = Application
stop()                                                                      // stops autocapture
```

- `screens`: a `screen` event named after the activity's simple class name (`CheckoutActivity`)
  when it resumes. `excludeScreens` applies and repeated names are skipped. Compose apps with one
  activity keep calling `screen` from their navigation listener (use `screens = false`).
- `lifecycle`: when the first activity starts, `app_installed {version, build}` or
  `app_updated {version, build, previousVersion, previousBuild}` (from `version` and `buildNumber`,
  stored in `directory`), then `app_opened {fromBackground: false}`; later `app_backgrounded` and
  `app_opened {fromBackground: true}` from a started-activity counter (rotations do not count).
  On backgrounding it runs `background()` for you. Install and update detection needs `directory`
  and `version`; no `app_installed` when the app already had Pulso state.
- Everything needs analytics consent and follows sampling and `beforeSend`, like `track`.

## Screens and events

```kotlin
pulso.screen("Settings")
pulso.track("purchase_tapped", mapOf("variant" to "v2"))
pulso.setSuperProperties(mapOf("theme" to "dark"))
pulso.screenDuration("Settings", 5200.0)
pulso.markAppReady()
```

Compose Navigation: track in a `NavController.OnDestinationChangedListener` using
`destination.route` (route templates such as `user/{id}` keep IDs out of names). Typed helpers:
`import dev.pulso.events.*` then `pulso.track_purchase_completed(p_product = "premium", p_price = 9.99)`.

## Consent

```kotlin
pulso.configureConsent(analytics = false, crashes = true, performance = false)
pulso.setConsent(true)                  // all three
val current = pulso.consent().get()     // Future<Map<String, Boolean>> — off the main thread
```

Consent persists in the `directory` file. Revoking analytics clears queued analytics events,
pending feedback and identity.

## Identity and flags

```kotlin
pulso.identify(user.id, mapOf("plan" to "pro"))
pulso.refreshFlags()                    // identify does not fetch flags; Future<Boolean>
val variant = pulso.flag("new-paywall").get() as? String ?: "control"   // background thread
val arm = pulso.experiment("paywall_v2").get()   // tracks experiment_exposure
pulso.reset()                           // logout
```

## Errors and performance

```kotlin
pulso.addBreadcrumb("ui", "Tapped pay", mapOf("step" to 2))
pulso.captureException(error)
pulso.captureMessage("Unexpected state")
val end = pulso.startSpan("load_feed"); end()
val items = pulso.measure("sync") { api.syncBlocking() }
pulso.metric("feed.items", 42.0, "count")
pulso.setTracePropagationTargets(listOf("https://api.example.invalid")) // traceparent only here
val load = pulso.startScreenLoad("Checkout")
val request = pulso.startRequest("GET", "https://api.example.invalid/cart", load)
// add request.headers to the HTTP call, then:
request.end(200)  // HTTP status, 0 for network failure
load.end()
```

## Surveys

Headless: Pulso delivers the questions and records outcomes, the app draws the UI. Needs analytics
consent; without it `surveys()` is empty, listeners never fire and outcomes are ignored.

```kotlin
// Surveys with a trigger open after the app tracks that event, once per process.
val remove = pulso.onSurvey { survey ->               // runs on the SDK worker thread
    mainHandler.post { showSurvey(survey) }
}
val available = pulso.surveys().get()                 // blocking: call off the main thread
pulso.surveyShown(survey.id)                          // still offered later
pulso.dismissSurvey(survey.id)                        // never offered again
pulso.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Fast"))
remove()
```

`PulsoSurvey` has `id`, `name`, `trigger` (null: show it any time from `surveys()`) and
`questions`; each `PulsoSurveyQuestion` has `id`, `type` (`PulsoSurveyQuestionType.RATING` 1-5,
`NPS` 0-10, `SINGLE`, `MULTIPLE`, `TEXT`), `prompt`, `required`, `choices` and optional
`lowLabel`/`highLabel`. Answer an Int for rating and nps, a String for single and text, and a
List of Strings for multiple. Outcome calls return `Future<Boolean>` like feedback (true once
sent); they are persisted and retried (`pendingSurveyResponses().get()`). A custom `Sender` should
throw `PulsoHttpException(status)` for non-200 responses so rejected outcomes are dropped. For a 429
or 503 use `PulsoHttpException(status, retryAfter)` with the `Retry-After` header in whole seconds (a
`Long?`), and queued data waits that long (one hour at most).

Compose apps that don't need their own design can use the optional `dev.pulso:pulso-compose`
library (`includeBuild` of `sdks/kotlin-compose`, see docs/survey-ui-compose.md). It draws all
question types, checks required ones and records shown, completed and dismissed:

```kotlin
PulsoSurveyHost(pulso)                                 // once near the root: opens triggered surveys
survey?.let { PulsoSurveyDialog(it, pulso, onClose = { survey = null }) } // a survey from surveys()
```

## Crashes

- `installCrashHandler()` writes uncaught JVM exceptions (with stack) to `pulso-<key>.crash` in
  `directory`, chains to the previous handler (so the app still crashes normally) and sends the
  report on the next launch. Install it after other crash SDKs if you want both to run.
- `collectNativeCrashes(context)` (extension in `dev.pulso`) reads ApplicationExitInfo on
  Android 11+ via reflection: native crashes (`AndroidNativeCrash`) and, only when the handler is
  not installed, Java crashes (`AndroidCrash`). Java crashes carry no stack; native crashes on
  Android 12+ carry the signal and the crashing thread's frames from the tombstone (upload
  unstripped `.so` files with `pulso upload-symbols`). Each exit is forwarded once; needs crash
  consent; not attributed to a user/session. Returns `Future<Int>`. ANRs (`ANR`) are forwarded too,
  with the system's reason and the main thread of the ANR trace. It also stores the running
  version and build with the process exit record, so later reports name the build they ran in.
- Call both once at startup. Pass `version = BuildConfig.VERSION_NAME` and
  `buildNumber = BuildConfig.VERSION_CODE.toString()` to `Pulso(...)` (needs `buildConfig = true`).
- `val stop = pulso.monitorHangs()` (`import dev.pulso.monitorHangs`) reports a main thread blocked
  for 2 s or more as a non-fatal `AppHang` with its stack, once per hang, only with crash consent.
  Call `stop()` in `onDestroy`.

## RevenueCat and feedback

See `revenuecat.md`. Feedback: `pulso.reportBug("Button does nothing")`,
`pulso.requestFeature("Dark mode")`, `pulso.feedback(message, kind = "other", email = null)`;
queued offline and retried.

## Debugging

`debug = true` enables `pulso.inspect().get()` (session, user, sent, pending, events) and
`pulso.simulateFlag("key", "v2")`.
