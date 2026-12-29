# From the app to the backend: one trace

English · [Español](distributed-traces.es.md) · [Performance of your apps](performance.md) · [Traces of your backends](backend-traces.md) · [Protocol](../protocol/distributed-traces.md)

See a request of your app and what your backend did with it, together. It answers "was it the backend, or something else?" for a slow or failed request.

It works with the header [`traceparent`](https://www.w3.org/TR/trace-context/), a W3C standard. The SDK of Pulso adds it to the requests to your backend, OpenTelemetry reads it there, and both sides end up with the same trace ID.

It is off until you do the steps below. Without them nothing changes.

## Turn it on

1. **Record requests** in your app, with the [performance spans](performance.md#record-spans). They need the consent for analytics and for performance.
2. **Send the traces of your backend** to the same app of Pulso, as in [Traces of your backends](backend-traces.md).
3. **Let the header in**, if your app runs in a browser. See [CORS](#cors-do-this-before-in-web-apps). Do it before the next step.
4. **Choose how much the backend keeps.** See [Sampling](#sampling-check-this-before-you-publish).
5. **List the origins** of your backend in the app:

```ts
// JavaScript, React Native and Expo
createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  performance: { instrumentFetch: true, tracePropagationTargets: ["https://api.example.invalid"] },
});
```

```swift
// Swift
await pulso.setTracePropagationTargets(["https://api.example.invalid"])
```

```kotlin
// Android (Kotlin) and Kotlin Multiplatform
pulso.setTracePropagationTargets(listOf("https://api.example.invalid"))
```

```dart
// Flutter
pulso.setTracePropagationTargets(['https://api.example.invalid']);
```

Then add the headers of `startRequest` to each request, as the [examples](performance.md#record-spans) do. `instrumentFetch` in JavaScript and `PulsoHttpClient` in Flutter do it for you.

List only origins that are yours. The header has random numbers and says nothing about the person, but whoever receives it could tie the requests of one trace together.

### Which requests get it

The origin must be the same: scheme, host and port. All the SDKs pass the [same list of cases](../protocol/fixtures/trace-propagation.json):

| With `https://api.example.invalid` in the list         | Header |
| ------------------------------------------------------ | ------ |
| `https://api.example.invalid/orders?id=1`              | Yes    |
| `https://API.example.invalid:443/`                     | Yes    |
| `http://api.example.invalid/`, another scheme          | No     |
| `https://api.example.invalid:8443/`, another port      | No     |
| `https://eu.api.example.invalid/`, a subdomain         | No     |
| `https://api.example.invalid./`, with a dot at the end | No     |
| `https://api.example.invalid@evil.invalid/`            | No     |
| `/orders`, relative, outside a web page                | No     |

- For a domain with letters like `ü`, write its `xn--` form in the list and in the request. Only JavaScript and Swift convert it.
- If your app already put its own `traceparent`, `instrumentFetch` and `PulsoHttpClient` leave it. With `startRequest` you decide which headers to add.
- Without consent for analytics or performance, or with the client closed, no request gets it. Withdrawing the consent stops it at once.
- `span.traceparent` is only text. If you copy it by hand into a request, Pulso cannot check the origin or the consent.

### Redirects

The SDK decides before the request leaves. If your backend then redirects to **another origin**, the HTTP client may take the header there, although it is not in the list. We saw it with `fetch` in Node.js and Bun, `HttpURLConnection`, `URLSession` and the client of Dart. They remove `Authorization` in that case, but not `traceparent`. A browser first asks the new origin with CORS.

What leaks is a random number, not an identity. If you still want to avoid it, do not redirect your API to other people's servers, or do not follow redirects in those requests:

| Client         | Setting                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------- |
| `fetch`        | `redirect: "error"`. React Native may ignore it                                               |
| OkHttp         | `followRedirects(false)`                                                                      |
| `URLSession`   | Answer `nil` in `urlSession(_:task:willPerformHTTPRedirection:newRequest:completionHandler:)` |
| `http` of Dart | `request.followRedirects = false`                                                             |

## CORS: do this before, in web apps

A browser asks your backend for permission before it sends this header to another origin. **If your backend does not allow it, the browser blocks the request of your app**, not only the trace. So change the backend first, and then the list:

```http
Access-Control-Allow-Headers: content-type, authorization, traceparent
```

Add `traceparent` to the headers that you already allow. If a proxy or a CDN answers the `OPTIONS` requests, change it there. The first request to each address may also need one more trip; `Access-Control-Max-Age` makes the browser remember the answer.

Apps for iOS and Android do not need this, and neither does a page that calls its own origin.

## Sampling: check this before you publish

The header says whether the app keeps the trace (`01`) or not (`00`). OpenTelemetry follows it by default, and that has a consequence: **with a sampler that starts with `parentbased_`, the app decides what your backend keeps**. With `parentbased_traceidratio` and `0.1` you may expect 10%, but every request with `01` is kept: 100% of the ones of your app.

| What the app sends                                          | Default of OpenTelemetry | `parentbased_traceidratio` at 10% | `traceidratio` at 10% |
| ----------------------------------------------------------- | ------------------------ | --------------------------------- | --------------------- |
| `01`: the app keeps the trace                               | All                      | **All**                           | 10%                   |
| `00`: `sampleRate` of the JavaScript SDK dropped it         | None                     | None                              | 10%                   |
| No header: no consent, origin not listed, or another client | All                      | 10%                               | 10%                   |

In the backend that your apps call, the safe setting is the one that does not look at the header:

```sh
export OTEL_TRACES_SAMPLER=traceidratio
export OTEL_TRACES_SAMPLER_ARG=0.1
```

The services **behind** it can use `parentbased_traceidratio`: who calls them is your own backend, and so they keep the same traces. With little traffic, the default is fine.

- Only the JavaScript SDK has `sampleRate`. The others send `01` in every request that has the header.
- Anybody can send this header to a public backend, also without your app, and even choose trace IDs that pass the sampling. Limit the requests at your proxy, and the spans in the [Collector](backend-traces.md#from-a-collector), for example with the `rate_limiting` policy of `tail_sampling`. Pulso has [its own limits](backend-traces.md#limits) too.
- With a sample, most requests of the app have no backend side. That is expected.

## What you see

Open a trace from any of these places. They lead to the same view:

- **Performance**: a slow or recent trace.
- An **issue**: **Traces before the error**. The [diagnostic package](issue-diagnostics.md) also says, for each request, which service answered, how long it took and whether it failed.
- A **session**: its requests link to their trace.
- **Setup › Services › Traces of your backends**, and the [impact of an incident](incident-impact.md).

Each span says whether it is from the app or from a service. Under each request of the app you find one of these answers:

| Answer                                               | When                                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| The backend failed                                   | The app got a 5xx, and the backend marks an error                                      |
| The backend received it, and the app got no answer   | The connection was cut, or the app stopped waiting. The backend may have done the work |
| It failed, and the backend reports no error          | The app got a 5xx. A proxy may have answered, or the backend does not mark its errors  |
| Most of the time was in the backend                  | Two thirds of the request, or more                                                     |
| Most of the time was outside the backend             | One third or less was of the backend                                                   |
| The time was shared between the backend and the rest | Something in between                                                                   |
| The times of both sides do not fit together          | The backend says that it worked for longer than the request lasted                     |

"Outside the backend" is **not** the time of the network. It is everything that the backend did not measure: the network, but also proxies, queues before your code, and the work of the phone itself.

### Clocks

The clock of a phone can be wrong by minutes, so Pulso never compares it with the one of your backend. It takes from each side only how long things lasted, and puts the backend **in the middle** of the request that called it, marked as **estimated place**. Between spans of the same backend, times are exact. If the backend lasted longer than the request, both start together and it says so.

### When one side is missing

**Nothing received from a backend** means just that. It does not say that the request did not arrive, or that the backend did nothing. The view lists what may have happened:

| Reason                                        | What to do                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| The request did not carry the trace           | Add its origin to the list, and the headers of `startRequest` to the request |
| The SDK does not say whether it carried it    | Update the SDK, or list the origins                                          |
| No backend sends its traces to this app       | Create a credential in this app                                              |
| It is older than what is kept of the backends | Backend spans last 7 days by default (`PULSO_TRACE_DAYS`)                    |
| It may still arrive                           | Wait a few minutes                                                           |
| The app got no answer                         | It may never have left the phone                                             |
| The backend or a Collector did not keep it    | Look at the [sampling](#sampling-check-this-before-you-publish)              |
| What answered does not continue traces        | A proxy, a cache, or a service without OpenTelemetry                         |
| Pulso refused it                              | Look at **Reception of traces**, in Traces of your backends                  |

The other way round, spans of a backend may come without a request of the app: the person gave no consent, the app sampled it out, their data expired or was erased, or it was not your app who called. They are shown apart, with the clock of the backend.

## Which side to trust

The public key of an app is inside the app, so anybody can send false spans of the **app**, also with the ID of a real trace. They can put a false request next to real spans of your backend. They cannot change those spans, their figures, or the reasons of the reception. If you investigate an abuse, trust the side of the backend.

## Privacy

- **It links people with your backend.** On its own, a span of a backend has no person. Joined with the app, it belongs to a request of a session, and so to a person. Say it in your privacy policy, and limit who can open the app in Pulso.
- **Consent.** Without consent for performance there is no header and no span of the app, so there is no link. Withdrawing it also drops what the phone had not sent yet. What your backend records of its own requests does not depend on it: that is [your decision](backend-traces.md#what-is-kept-and-what-is-not).
- **Who sees it.** Going from a trace to a session needs the same permission as seeing sessions.
- **Export.** The [data of a person](privacy.md#access-portability-and-erasure-requests) include `backendSpans` and `backendLogs`: the spans under their requests and the [logs](backend-logs.md#whose-data-it-is) that go with them, with a note about what is missing.
- **Erasing.** The requests of the person are deleted. The spans of the backend stay without them, and get **another trace ID**, so that an old export or log cannot tie them to the person again. The logs of those traces lose the trace and their message. The figures of the backend do not change.
- Pulso does not reach the copies that you keep in other systems, such as the logs of your backend or a Collector that exports to somebody else.

## Limits

| What                          | Limit                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| Spans in the view of a trace  | 1,000 of the app and 1,000 of the backends. It says how many are not shown               |
| Backend spans in the export   | 5,000, of the 2,000 newest spans of the person. `truncated` says if there were more      |
| Where both sides must be      | In the same app of Pulso. Two apps never see the traces of each other                    |
| A request that is tried again | Attempts under the same span are counted. Each `startRequest` is a request of its own    |
| A trace ID that comes back    | The first span with each ID counts. The view says how many were repeated                 |
| Queues                        | A backend that continues the trace in a queue is shown. One that only adds a link is not |

## If it does not work

| What you see                                                 | Solution                                                                                                          |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| The web app fails with a CORS error after you list an origin | Allow `traceparent` in `Access-Control-Allow-Headers`, also in the proxy. Meanwhile, take the origin off the list |
| No request carries the trace                                 | Check the origin, letter by letter and with its port, and the consent for performance                             |
| It works in one platform only                                | Each app has its own list. In native SDKs, add `request.headers` to the request yourself                          |
| Both sides are there, but in two traces                      | A proxy removes the header, or another tool in the app writes its own                                             |
| The backend has the trace, but not under the request         | A service or proxy in between continued it and does not send its spans to Pulso                                   |
| The backend keeps many more traces than before               | Its sampler follows the app. Use [`traceidratio`](#sampling-check-this-before-you-publish)                        |

## With the API and AI agents

`GET /api/apps/:appId/distributed-traces/:traceId` gives both sides, with the `read` permission. See the [protocol](../protocol/distributed-traces.md). Agents use `pulso_backend_trace`, one of the [MCP tools of services](mcp-service-tools.md), which never gives them the ID of the person.
