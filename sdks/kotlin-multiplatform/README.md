# Pulso for Kotlin Multiplatform

Build from this directory on macOS with JDK 17 and Xcode installed using
`../kotlin/gradlew jvmTest compileKotlinIosSimulatorArm64 compileKotlinIosArm64 publishToMavenLocal`.
Use `dev.pulso:pulso-multiplatform:0.15.0` in commonMain with mavenLocal enabled.

Run on a single background worker. Supply your own synchronous JSON POST function that returns the response text on success and throws on network or HTTP errors. Throw `PulsoHttpException(status)` for a response other than 200, so that survey outcomes the server rejects are dropped instead of retried. For a 429 or 503, pass the `Retry-After` header in whole seconds as the second value, `PulsoHttpException(status, retryAfter)`: `flush()` then returns false without sending anything until that time passes, one hour at most. Disable redirects. Store one snapshot per endpoint and public key in private app storage.

```kotlin
val pulso = dev.pulso.shared.Pulso(endpoint, key, "ios",
    restored = store.read(), persist = { store.write(it) },
    post = { url, body -> http.postJson(url, body) })
pulso.track("demo_tap")
while (pulso.pending > 0 && pulso.flush()) { /* drain acknowledged batches */ }
```

The host schedules flushing and retries. The queue holds the latest 1,000 events. Calling setConsent(false) erases queued events and identity. The shared client covers tracking, screens, identity, consent, flags, experiments, feedback, surveys, performance, errors and RevenueCat identity. An app that only needs some of that passes them, for example `modules = setOf(PulsoModule.ERRORS)`. See [Modules](../../docs/modules.md#install-only-what-you-use). Pass `deployment = PulsoDeployment(releaseId = "checkout-2.4.0")` to record the [release and deployment](../../docs/deployment-context.md) of each event.

## Remote Config

Remote Config is opt-in: pass `PulsoModule.CONFIG`, a `pck_…` app/environment key, and (optionally) typed JSON defaults. Supply `configFetch` as the host's GET adapter; it receives the `/v1/config` URL and request headers and must return status, body, and ETag, including 304. Creating the client never uses the network. Call `refreshConfig()` on the worker right after creating it, and `foreground()` when the app comes back (autocapture does it for you). `flush()` also refreshes when `configRefreshIntervalMs` (five minutes by default, zero to never do it) has passed. Each call runs on the calling thread. The cache is stored in the client's existing persisted state under a hash of endpoint, app key, and config key. Invalid keys or an omitted module make no config requests.

```kotlin
import dev.pulso.shared.*

val pulso = Pulso(
    endpoint = "https://example.invalid",
    publicKey = "pk_demo",
    platform = "ios",
    restored = savedState,
    persist = { state -> saveState(state) },
    modules = setOf(PulsoModule.ANALYTICS, PulsoModule.CONFIG),
    configKey = "pck_demo",
    configDefaults = buildJsonObject { put("checkout-new", false) },
    configFetch = hostConfigGet,
    post = hostPost,
)
pulso.refreshConfig() // on the worker; until it answers, getters use the cache or the defaults
val enabled = pulso.getBoolean("checkout-new")
```

The host adapter must keep the config key in `x-pulso-config-key`, send `If-None-Match` when provided, and never put the key in a URL or logs. `getBoolean`, `getString`, `getNumber`, `getJson`, `getValue`, `getValues`, `onConfigChange`, `refreshConfig` and `foreground` are available on the shared client.

## Surveys

Surveys are headless: the app draws them. They need analytics consent. `surveys()` returns the surveys this person may see and fetches through `post` when its cache is older than 5 minutes. `onSurvey { survey -> … }` returns a remover and fires a survey whose trigger the app tracks, at most once per process: right after `track` when the surveys are fresh, otherwise at the next `flush()` or `surveys()` call. Record outcomes with `surveyShown(id)`, `dismissSurvey(id)` and `completeSurvey(id, mapOf("nps" to 9))`. They return a `Boolean` like `feedback`, and `flush()` keeps sending them from the snapshot (`pendingSurveyResponses`). See [Surveys](../../docs/surveys.md).

## Crashes

Call `installCrashHandler()` early to record unhandled Kotlin exceptions on JVM and iOS. The report is written through `persist` before the previous handler runs, so `persist` must write synchronously. It is sent on the next launch.

Call `collectNativeCrashes(worker)` on iOS to forward MetricKit crash diagnostics as MetricKit delivers them, on the client's worker (`collectNativeCrashes()` without a worker forwards only what was already delivered), or `collectNativeCrashes(context)` on Android 11+ to forward ApplicationExitInfo crash exits. Reports are forwarded once, need crash consent and stay outside the current session. On Android, Java exits are skipped while the crash handler is active because it already kept the stack trace. ANRs and MetricKit hangs are forwarded too, and `monitorMainThreadHangs(worker)` reports a blocked Android main thread while the app runs. Pass `appVersion` and `buildNumber` so reports match the exact build. See [ANRs, hangs and native stacks](../../docs/native-diagnostics.md).

## Autocapture

Autocapture is off by default. Call it once at launch on the worker. Android and iOS deliver their callbacks on the main thread, so they are handed to `worker`, which must run them on the client's worker:

```kotlin
// Android, in Application.onCreate
val stop = pulso.enableAutocapture(application, worker, screens = true, lifecycle = true)
// iOS: lifecycle only, screens stay manual
val stop = pulso.enableAutocapture(worker)
```

On Android, resumed activities become `screen` events named after their simple class name. Lifecycle sends `app_installed` or `app_updated` from `appVersion` and `buildNumber`, `app_opened` and `app_backgrounded`, and runs `background()` when the app goes to the background. Installs are detected only for a fresh client: none is sent when `restored` had earlier state. The returned function stops autocapture. See [Autocapture](../../docs/platforms.md#autocapture).
