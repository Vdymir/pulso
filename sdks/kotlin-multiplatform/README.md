# Pulso for Kotlin Multiplatform

Build from this directory on macOS with JDK 17 and Xcode installed using
`../kotlin/gradlew jvmTest compileKotlinIosSimulatorArm64 compileKotlinIosArm64 publishToMavenLocal`.
Use `dev.pulso:pulso-multiplatform:0.1.0` in commonMain with mavenLocal enabled.

Run on a single background worker. Supply your own synchronous JSON POST function that returns the response text on success and throws on network or HTTP errors. Disable redirects. Store one snapshot per endpoint and public key in private app storage.

```kotlin
val pulso = dev.pulso.shared.Pulso(endpoint, key, "ios",
    restored = store.read(), persist = { store.write(it) },
    post = { url, body -> http.postJson(url, body) })
pulso.track("demo_tap")
while (pulso.pending > 0 && pulso.flush()) { /* drain acknowledged batches */ }
```

The host schedules flushing and retries. The queue holds the latest 1,000 events. Calling setConsent(false) erases queued events and identity. This shared client supports tracking, screens and identity. Use the dedicated platform SDKs for flags, feedback and performance.
