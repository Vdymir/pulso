# Platform SDKs and typed events

All clients use [Protocol v1](../protocol/README.md). Start with a test app and a public key. Use HTTPS and separate keys for different environments. Open SDK Health in the app dashboard to inspect delivery by client and version. Ingestion counters describe requests reaching the server. Offline queues remain invisible until they connect.

| Target | Local integration |
| --- | --- |
| React Native, Expo, web, Node.js | [JavaScript guide](integrations.md) |
| Apple platforms | Add sdks/swift as a local Swift package and import Pulso. Await actor methods. |
| Android | Include sdks/kotlin as a composite Gradle build. Pass filesDir for persistence and close the client at the end of its lifetime. |
| Flutter mobile | Add sdks/flutter as a path dependency. Initialize the binding before Pulso.create and register navigatorObserver. |
| Kotlin Multiplatform | [Host adapters for JVM and iOS](../sdks/kotlin-multiplatform/README.md) |

The new clients are source integrations. See [samples](../examples/README.md) for initialization and lifecycle calls. Swift, Android and Flutter support explicit error reporting, metrics, flags, feedback and RevenueCat identity linking. Send revenue through the server webhook. The JavaScript debugger, automatic native crash collection and purchase wrappers are outside these clients. Obtain required consent before initializing tracking. Use reset on logout. Avoid sensitive properties.

## Share a tracking plan

Edit [events.json](../protocol/events.json). Event and property names must start with a lowercase ASCII letter and contain only lowercase letters, digits or underscores, up to 120 characters. Properties are required and support string, number and boolean. From the repository root run:

```sh
node protocol/events.mjs
node protocol/events.mjs --check
node --test protocol/events.test.mjs
```

Pass a registry path and output directory as positional arguments to use your own plan. Generation replaces the five named output files. Copy the matching [generated file](../examples/generated) into your application. For Kotlin use Events.kt for Android or SharedEvents.kt for KMP and import dev.pulso.events.*. The p_ prefix protects parameter names from language keywords. Wire names remain unchanged.

| Language | Record a purchase event |
| --- | --- |
| TypeScript | `track_purchase_completed(client, "premium", 9.99)` |
| Swift | `await client.track_purchase_completed(p_product: "premium", p_price: 9.99)` |
| Kotlin / KMP | `client.track_purchase_completed(p_product = "premium", p_price = 9.99)` |
| Dart | `client.track_purchase_completed(p_product: 'premium', p_price: 9.99)` |

The registry generates client helpers. The ingestion API continues to accept unregistered custom events. CI checks generated files and validates captured SDK requests. Version tags beginning with v also produce downloadable source and npm artifacts. Registry publication is separate.
