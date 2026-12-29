# @vdymirlabs/pulso-performance

Performance helpers for [Pulso](https://github.com/Vdymir/pulso), a self-hosted, open-source app analytics platform. The core client already records app startup, screen loads and requests as spans in a W3C trace, plus Web Vitals on the web. This package adds `stalls()`, a client integration that detects when the JavaScript thread is blocked and records each stall as a `js.stall` metric, which is most useful in React Native and Expo. It also exposes the low-level `observeWebVitals` and `instrumentFetch` helpers that the core client is built on. Use it for stall detection, or to wire Web Vitals and request tracing yourself. This package re-exports [`@vdymirlabs/pulso/performance`](https://www.npmjs.com/package/@vdymirlabs/pulso).

## Prerequisites

- **The core SDK**, `@vdymirlabs/pulso`, on the same version, and the runtimes it supports: modern browsers, React Native or Expo (Hermes), and Node.js 18 or later.
- `observeWebVitals` needs a browser with `PerformanceObserver`. `instrumentFetch` needs a global `fetch`. Both do nothing where these are missing.
- **A running Pulso server.** Run it locally or deploy it with Docker as described in [Run locally](https://github.com/Vdymir/pulso#run-locally) and [Deploy](https://github.com/Vdymir/pulso#deploy).
- **An app public key.** In the Pulso dashboard, select **New app** and copy its public key (`pk_...`) from **Settings**.

> Clients only ever use the public key. Never put the admin token, an API token or any other secret in app code: the SDK refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and stays disabled.

## Installation

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-performance
bun add @vdymirlabs/pulso @vdymirlabs/pulso-performance
pnpm add @vdymirlabs/pulso @vdymirlabs/pulso-performance
yarn add @vdymirlabs/pulso @vdymirlabs/pulso-performance
```

## Step-by-step setup

1. **Configure the core client and add `stalls()`.** `instrumentFetch` records your app's `fetch` calls as `http.request` spans (never Pulso's own requests), `sampleRate` keeps a fraction of traces, and `tracePropagationTargets` lists the origins that receive a `traceparent` header. In React Native pass `AppState` to `stalls()`, so time spent in the background is not counted as a stall.

   ```ts
   import { AppState } from "react-native";
   import { createPulso } from "@vdymirlabs/pulso";
   import { stalls } from "@vdymirlabs/pulso-performance";

   export const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     performance: { instrumentFetch: true, sampleRate: 0.2, tracePropagationTargets: ["https://example.invalid"] },
     integrations: [stalls({ appState: AppState, threshold: 500 })],
   });
   ```

2. **Mark when the app is ready** to record the `app.start` span, once per launch. In React Native, install [`@vdymirlabs/pulso-native`](https://www.npmjs.com/package/@vdymirlabs/pulso-native) so it counts from the start of the process.

   ```ts
   pulso.markAppReady();
   ```

3. **Trace screen loads and the work inside them.**

   ```ts
   const load = pulso.startScreenLoad("Feed");
   const request = pulso.startRequest("GET", "https://example.invalid/api/feed", load);
   const res = await fetch("https://example.invalid/api/feed", { headers: request.headers });
   request.end(res.status);
   load.child("feed.render").end({ items: 20 });
   load.end();
   ```

4. **Grant performance consent.** Spans and metrics need both analytics and performance consent (see below).

## Usage

### `stalls(options?)`

Returns an integration for `integrations`. Every 250 ms it checks how late the timer fired, and records `js.stall` in milliseconds when the delay reaches `threshold`.

| Option      | Default | Purpose                                                                   |
| ----------- | ------- | ------------------------------------------------------------------------- |
| `appState`  | none    | React Native `AppState`. Stalls are ignored while the app is not `active` |
| `threshold` | `500`   | Minimum delay in milliseconds to record                                   |

Delays can include pauses by the operating system. The timer stops when you call `pulso.close()`.

### What the client records

| Name                                                   | Kind   | Recorded by                                          |
| ------------------------------------------------------ | ------ | ---------------------------------------------------- |
| `app.start`                                            | Span   | `markAppReady()`, with `type` and `source`           |
| `screen.load`                                          | Span   | `startScreenLoad(screen)` … `end()`                  |
| `http.request`                                         | Span   | `startRequest(method, url)` or `instrumentFetch`     |
| any name                                               | Span   | `beginSpan(name)`, `startSpan(name)`, `span.child()` |
| `web.lcp`, `web.inp`, `web.fcp`, `web.ttfb`, `web.cls` | Metric | Web Vitals on the web (`performance.webVitals`)      |
| `js.stall`                                             | Metric | `stalls()`                                           |

Spans carry `traceId`, `spanId`, an optional parent and a status. `end(attrs?, status?)` records a span once and returns its duration; pass `"error"` for a failed operation. `http.request` carries `method`, `host`, `path` and `status`: the query string is dropped and identifier segments become `:id`. Status 0 (network failure) and 5xx mark it as an error.

### Low-level helpers

The client already wires these when `performance.webVitals` (default on the web) and `performance.instrumentFetch` are on. Call them yourself only for custom setups, and report through the client so consent and sampling still apply.

```ts
import { createPulso } from "@vdymirlabs/pulso";
import { instrumentFetch, observeWebVitals } from "@vdymirlabs/pulso-performance";

const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  performance: { webVitals: false, tracePropagationTargets: ["https://example.invalid"] },
});

// FCP and TTFB on load; LCP, CLS and INP when the page is first hidden
const stopVitals = observeWebVitals((name, value, unit) => pulso.recordMetric(name, value, unit));

// Wraps global fetch and skips URLs that start with the first argument. The optional tracer
// records an http.request span and adds its headers (traceparent for listed origins).
const stopFetch = instrumentFetch(
  "https://pulso.example.invalid",
  ({ method, host, path, status, durationMs }) => console.debug(method, host, path, status, durationMs),
  (method, url) => pulso.startRequest(method, url),
);

// Both return a function that removes the observers or restores fetch
stopVitals();
stopFetch();
```

## Privacy and consent

Analytics, crashes and performance are separate consent switches. Spans and metrics, including `js.stall`, are recorded only while both analytics and performance consent are granted, and no `traceparent` header is added without them:

```ts
pulso.setConsent({ analytics: true, performance: true });
pulso.setConsent({ performance: false }); // stops spans and metrics and drops queued ones
```

Trace propagation is off by default and limited to the origins you list. Pulso adds only `traceparent`: never `tracestate`, baggage, cookies, keys or user identifiers. Request and response headers are never recorded. In web apps, allow `traceparent` in the CORS settings of your backend first, or the browser blocks the request. Read also about [sampling and redirects](https://pulso.vdymirlabs.com/docs/reference/distributed-traces/).

## Documentation

- [Performance and tracing](https://github.com/Vdymir/pulso/blob/main/docs/performance.md)
- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Expo Router signals, including `js.stall`](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#expo-router)
- [ANRs, hangs and native stacks](https://github.com/Vdymir/pulso/blob/main/docs/native-diagnostics.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/performance/LICENSE)
