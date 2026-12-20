# Pulso for Kotlin Multiplatform

Build from this directory on macOS with JDK 17 and Xcode installed using
`../kotlin/gradlew jvmTest compileKotlinIosSimulatorArm64 compileKotlinIosArm64 publishToMavenLocal`.
Use `dev.pulso:pulso-multiplatform:0.2.0` in commonMain with mavenLocal enabled.

Run on a single background worker. Supply your own synchronous JSON POST function that returns the response text on success and throws on network or HTTP errors. Disable redirects. Store one snapshot per endpoint and public key in private app storage.

```kotlin
val pulso = dev.pulso.shared.Pulso(endpoint, key, "ios",
    restored = store.read(), persist = { store.write(it) },
    post = { url, body -> http.postJson(url, body) })
pulso.track("demo_tap")
while (pulso.pending > 0 && pulso.flush()) { /* drain acknowledged batches */ }
```

The host schedules flushing and retries. The queue holds the latest 1,000 events. Calling setConsent(false) erases queued events and identity. The shared client covers tracking, screens, identity, consent, flags, experiments, feedback, performance, errors and RevenueCat identity.

## Crashes

Call `installCrashHandler()` early to record unhandled Kotlin exceptions on JVM and iOS. The report is written through `persist` before the previous handler runs, so `persist` must write synchronously. It is sent on the next launch.

Call `collectNativeCrashes()` on iOS to forward MetricKit crash diagnostics, or `collectNativeCrashes(context)` on Android 11+ to forward ApplicationExitInfo crash exits. Reports are forwarded once, need crash consent and stay outside the current session. On Android, Java exits are skipped while the crash handler is active because it already kept the stack trace. ANRs and MetricKit hangs are forwarded too, and `monitorMainThreadHangs(worker)` reports a blocked Android main thread while the app runs. Pass `appVersion` and `buildNumber` so reports match the exact build. See [ANRs, hangs and native stacks](../../docs/native-diagnostics.md).
