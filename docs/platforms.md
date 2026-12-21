# Platform SDKs and typed events

All clients use [Protocol v1](../protocol/README.md). Start with a test app and a public key. Use HTTPS and separate keys for different environments. Open SDK Health in the app dashboard to inspect delivery by client and version. Ingestion counters describe requests reaching the server. Offline queues remain invisible until they connect.

| Target                           | Local integration                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| React Native, Expo, web, Node.js | [JavaScript guide](integrations.md)                                                                                             |
| Apple platforms                  | Add sdks/swift as a local Swift package and import Pulso. Await actor methods.                                                  |
| Android                          | Include sdks/kotlin as a composite Gradle build. Pass filesDir for persistence and close the client at the end of its lifetime. |
| Flutter mobile                   | Add sdks/flutter as a path dependency. Initialize the binding before Pulso.create and register navigatorObserver.               |
| Kotlin Multiplatform             | [Host adapters for JVM and iOS](../sdks/kotlin-multiplatform/README.md)                                                         |

The new clients are source integrations. See [samples](../examples/README.md) for initialization and lifecycle calls. Swift, Android, Flutter and Kotlin Multiplatform share the JavaScript feature set: sessions, identity, granular consent, redaction, route normalization, sampling, flags and experiments with debug overrides, an event inspector, breadcrumbs and errors, performance spans, offline feedback, RevenueCat identity, subscription changes and purchase wrappers. Send revenue through the server webhook. The visual JavaScript debugger panel is web and React Native only; the other clients expose the same data through inspect. Obtain required consent before initializing tracking. Use reset on logout. Avoid sensitive properties.

## Crash reports

| Client               | Unhandled exceptions                                                                    | Operating system reports                                                           |
| -------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Swift                | Reported by MetricKit                                                                   | `await client.collectNativeCrashes()` reads MetricKit on iOS 14+ and macOS 12+     |
| Android (Kotlin)     | `client.installCrashHandler()` stores the stack on disk and sends it on the next launch | `client.collectNativeCrashes(context)` reads ApplicationExitInfo on Android 11+    |
| Flutter              | `captureUnhandled: true` in `Pulso.create`                                              | `await client.collectNativeCrashes()` uses the bundled iOS and Android plugin code |
| Kotlin Multiplatform | `installCrashHandler()` on JVM and iOS                                                  | `collectNativeCrashes()` on iOS, `collectNativeCrashes(context)` on Android        |

Call these once at startup. Each report is forwarded once, needs crash consent and is not attributed to the current user or session. Android also forwards ANRs with the main thread of their trace, and MetricKit also forwards hangs. On Android, `client.monitorHangs()` (Kotlin) or `monitorMainThreadHangs(worker)` (KMP) reports a blocked main thread while the app runs. Pass the build number (`buildNumber`) so reports match the exact build; see [ANRs, hangs and native stacks](native-diagnostics.md). MetricKit delivers reports late and dates them at the end of its reporting interval. Android Java crash exits carry no stack; native crash exits on Android 12+ carry the signal and the crashing thread's frames. With the Android crash handler active, Java exits are skipped because the handler already sent the stack. None of these guarantee coverage of every native crash.

## Share a tracking plan

Edit [events.json](../protocol/events.json). Event and property names must start with a lowercase ASCII letter and contain only lowercase letters, digits or underscores, up to 120 characters. Properties are required and support string, number and boolean. From the repository root run:

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
bun test protocol/events.test.mjs
```

Pass a registry path and output directory as positional arguments to use your own plan. Generation replaces the five named output files. Copy the matching [generated file](../examples/generated) into your application. For Kotlin use Events.kt for Android or SharedEvents.kt for KMP and import dev.pulso.events.*. The p_ prefix protects parameter names from language keywords. Wire names remain unchanged.

| Language     | Record a purchase event                                                      |
| ------------ | ---------------------------------------------------------------------------- |
| TypeScript   | `track_purchase_completed(client, "premium", 9.99)`                          |
| Swift        | `await client.track_purchase_completed(p_product: "premium", p_price: 9.99)` |
| Kotlin / KMP | `client.track_purchase_completed(p_product = "premium", p_price = 9.99)`     |
| Dart         | `client.track_purchase_completed(p_product: 'premium', p_price: 9.99)`       |

The registry generates client helpers. The ingestion API continues to accept unregistered custom events. CI checks generated files and validates captured SDK requests. Version tags beginning with v also produce downloadable source and npm artifacts. Registry publication is separate.
