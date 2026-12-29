# Performance and tracing

[Español](performance.es.md)

Pulso measures app startup, screen loads and network requests as **spans**. Spans that belong to the same operation share a [W3C trace](https://www.w3.org/TR/trace-context/) and form a parent-child tree, so the Performance tab can show where the time went: a screen load, the requests it waited for, and anything you measured inside them.

Performance data needs both analytics and performance consent. Performance is its own switch, so a user can allow analytics and refuse performance, but it never turns on without analytics. Without both, no span is recorded or propagated.

## What is recorded

| Span           | Recorded by                             | Attributes                                       |
| -------------- | --------------------------------------- | ------------------------------------------------ |
| `app.start`    | `markAppReady()`, once per launch       | `type`: `cold`, `source`, `beforeSdkMs`          |
| `screen.load`  | `startScreenLoad(screen)` … `end()`     | `screen`: the route, with IDs replaced by `[id]` |
| `http.request` | `startRequest(method, url)` … `end(n)`  | `method`, `host`, `path` (no query), `status`    |
| any name       | `beginSpan(name)` or `span.child(name)` | the attributes you pass                          |

Each span is a `perf` event with `traceId`, `spanId`, an optional `parentSpanId` and a `status` of `ok` or `error`. Requests with status 0 (network failure) or 5xx are errors. Request URLs are reduced to host and route: the query string and fragment are dropped and identifier segments (numbers, UUIDs, long hex or tokens) become `:id`. The server strips queries again, so older clients cannot store them either. Request and response headers are never recorded.

## App start

`app.start` is the time a person waits after opening the app. It ends when you call `markAppReady()`, so call it when the first useful screen shows. `source` tells what it counts from:

| `source`     | Counts from                                             | When                                                                          |
| ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `process`    | The start of the process, before any of your code ran   | iOS, Android 7.0+, and React Native with `@vdymirlabs/pulso-native`           |
| `sdk_init`   | The creation of the client, so native launch is missing | Without that package (Expo Go), after a reload, and when iOS prewarms the app |
| `navigation` | The start of the page navigation                        | Browsers                                                                      |
| `custom`     | The `startedAt` you pass                                | JavaScript                                                                    |

With `process`, `beforeSdkMs` is the part before the client existed: native launch, libraries, and the JavaScript bundle or the Dart VM. If it is most of the time, look there before you optimize your first screen.

**Create the client as early as you can**: in `Application.onCreate` on Android, in the `App` or app delegate on iOS, and at the top level of a module in React Native. The SDK looks at the launch at that moment, and iOS stops telling whether it prewarmed the app soon after.

Pulso leaves out values that nobody waited for: launches in the background (a push, a job, a location change), even if the person opens the app later, and starts longer than three minutes. Only the first client of a process counts from its start, because an over-the-air update or a hot restart keeps the process.

`createExpoPulso` reads the launch when `@vdymirlabs/pulso-native` is installed. With `createPulso`, pass it yourself:

```ts
import { createPulso } from "@vdymirlabs/pulso";
import { nativeLaunch } from "@vdymirlabs/pulso-native";

export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  launch: nativeLaunch(),
});
```

SDKs older than the one that added `source` count from the creation of the client on every platform except the web. Startup times rise when you update, although the app is not slower.

## Record spans

```ts
// JavaScript / React Native
const load = pulso.startScreenLoad("Checkout");
const request = pulso.startRequest("GET", "https://api.example.invalid/cart", load);
const res = await fetch("https://api.example.invalid/cart", { headers: request.headers });
request.end(res.status);
const render = load.child("checkout.render");
render.end();
load.end();
pulso.markAppReady();
```

```swift
// Swift
let cartURL = URL(string: "https://api.example.invalid/cart")!
let load = await pulso.startScreenLoad("Checkout")
let request = await pulso.startRequest("GET", url: cartURL, parent: load)
var urlRequest = URLRequest(url: cartURL)
request.apply(to: &urlRequest)
let (_, response) = try await URLSession.shared.data(for: urlRequest)
await request.end(status: (response as? HTTPURLResponse)?.statusCode ?? 0)
await load.child("checkout.render").end()
await load.end()
await pulso.markAppReady()
```

```kotlin
// Android (Kotlin) and Kotlin Multiplatform
val load = pulso.startScreenLoad("Checkout")
val request = pulso.startRequest("GET", "https://api.example.invalid/cart", load)
val call = Request.Builder().url("https://api.example.invalid/cart") // OkHttp
request.headers.forEach { (name, value) -> call.header(name, value) }
val code = okHttp.newCall(call.build()).execute().use { it.code }
request.end(code)
load.child("checkout.render").end()
load.end()
pulso.markAppReady()
```

```dart
// Flutter
final cart = Uri.parse('https://api.example.invalid/cart');
final load = pulso.startScreenLoad('Checkout');
final request = pulso.startRequest('GET', cart, parent: load);
final res = await http.get(cart, headers: request.headers);
request.end(res.statusCode);
load.child('checkout.render').end();
load.end();
pulso.markAppReady();
```

`end()` records a span once and returns its duration in milliseconds; later calls return the same duration. Pass `"error"` as the status (`end({}, "error")` in JavaScript, `end(status: "error")` in Swift, `end("error")` in Kotlin, `end(status: 'error')` in Dart) for a failed operation. In JavaScript, `startSpan` and `measure` keep working and now produce spans too; `beginSpan` is the same as `startSpan`.

## Measure requests automatically

- **JavaScript**: `performance: { instrumentFetch: true }` wraps global `fetch` and records every request except Pulso's own traffic.
- **Flutter**: wrap your client, `final http = PulsoHttpClient(pulso);`, and use it for your requests.
- **Swift, Kotlin, KMP**: call `startRequest` around your HTTP client (for example an OkHttp interceptor or a `URLSession` helper).

## Propagate trace context to your backend

Your backend can join the trace when your requests carry a `traceparent` header (OpenTelemetry and most tracing systems read it). If it also sends its traces to Pulso, you see [both sides together](distributed-traces.md). Propagation is **off by default** and limited to origins you list:

```ts
createPulso({ /* … */ performance: { tracePropagationTargets: ["https://api.example.invalid"] } });
```

```swift
await pulso.setTracePropagationTargets(["https://api.example.invalid"])
```

```kotlin
pulso.setTracePropagationTargets(listOf("https://api.example.invalid"))
```

```dart
pulso.setTracePropagationTargets(['https://api.example.invalid']);
```

A request gets the header only when all of these hold:

1. Its origin (scheme, host and port) equals a listed origin. `https://api.example.invalid` does not match `http://api.example.invalid`, `https://api.example.invalid:8443` or `https://eu.api.example.invalid`. In JavaScript you can also pass a `RegExp`, tested against the origin.
2. Analytics and performance consent are granted and the client is open.
3. The app has not already set a `traceparent` header on that request.

Before you list an origin, read about [CORS](distributed-traces.md#cors-do-this-before-in-web-apps), because a browser blocks the request if your backend does not allow the header, and about [sampling](distributed-traces.md#sampling-check-this-before-you-publish), because your backend may keep many more traces. The HTTP client may also take the header along in a [redirect](distributed-traces.md#redirects).

Only `traceparent` is added. Pulso never adds `tracestate`, baggage, cookies, keys or user identifiers to your requests. Each span starts a trace unless you pass a parent; a `traceparent` value can also be the parent in JavaScript (`beginSpan("work", undefined, header)`), for example to continue a trace started by a web view.

## Sampling

In JavaScript, `performance.sampleRate` applies per trace: a trace is kept or dropped as a whole, and the `traceparent` flag tells your backend which. The native SDKs record every span.

## Dashboard and API

The Performance tab shows [each version against the one before it](#compare-versions), startup percentiles by type, `screen.load` percentiles by screen, the slowest HTTP routes and the 50 most recent or slowest traces. Select a trace to see its spans as a waterfall; children are indented under their parent and failed spans are highlighted.

| Endpoint                                             | Returns                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /api/apps/:id/performance?days=`                | Metrics, HTTP routes, trends, `startup` and `screens`                   |
| `GET /api/apps/:id/performance/releases?days=&name=` | One time measurement by platform, version and update                    |
| `GET /api/apps/:id/traces?days=&sort=`               | Recent traces (`sort=slow` for slowest), optional `name=`               |
| `GET /api/apps/:id/traces/:traceId`                  | Every span of one trace with offsets, or 404                            |
| `GET /api/apps/:id/distributed-traces/:traceId`      | The same trace with the [spans of your backends](distributed-traces.md) |

## Compare versions

**By version** answers whether a release made the app slower. Pick any measurement in milliseconds; it starts with `app.start`. Each version is compared, on its own platform, with the closest older version that has 30 or more users.

| Verdict         | Meaning                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| Slower          | The p75 grew 5 % or more, and the share of slow users grew with 95 % confidence                               |
| Faster          | The same, in the other direction                                                                              |
| Stable          | Neither of the two                                                                                            |
| Not enough data | One of the versions has fewer than 30 users, or the measurement has no version                                |
| Not comparable  | The older versions measure `app.start` from another moment (its `source` attribute), so the figures would lie |
| Baseline        | There is no older version in the period                                                                       |

A user is slow when their median is above the p75 of the older version. Counting users instead of samples keeps a few very active people from deciding the verdict.

Apps that use `expo-updates` also see the over-the-air updates of each version, compared in the order they first appeared, because an update can change the speed without a new version. Measurements stored before Pulso kept the update ID count for the version but not for its updates.

A new version reaches some users first, often the ones with newer phones, so the comparison shows what changed with a release, not what caused it. Use an [experiment](experiments.md) to prove a cause. The report reads the newest 200,000 measurements of the period, and `sampled` is `true` when there were more.

## Limitations

- Only cold starts are measured. Warm starts (returning from the background) are not reported yet.
- Screen loads end when you call `end()`; no SDK detects "screen ready" on its own.
- Native SDKs do not instrument `URLSession`, OkHttp or other clients automatically; use `startRequest`.
- In native SDKs a parent must be a `PulsoSpan`; only JavaScript accepts a `traceparent` string as a parent.
- Pulso shows what your backend did only if it [sends its traces](backend-traces.md) and your requests [carry the header](distributed-traces.md).
