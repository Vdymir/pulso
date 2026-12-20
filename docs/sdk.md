# Pulso SDK

English · [Español](sdk.es.md) · [Installation and integrations](integrations.md)

`@vdymirlabs/pulso` works in browsers, React Native, Expo and Node.js. Create the client once outside your UI. A missing endpoint or public key, or `enabled: false`, returns a disabled client with local flag defaults. Disabled clients do not make requests or install handlers. Use only the app's public key (`pk_…`): the SDK refuses values starting with `sk_`, `pat_`, `rcw_` or `Bearer `, logs `[pulso] disabled:` with only the prefix and stays disabled. See [Keys in apps](../SECURITY.md#keys-in-apps).

## React on the web

```tsx
import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useTrack } from "@vdymirlabs/pulso/react";

const pulso = createPulso({
  endpoint: "https://pulso.example.com",
  publicKey: "pk_…",
  defaults: { "new-paywall": "control" },
  performance: { instrumentFetch: true },
});

function Paywall() {
  useScreen("Paywall");
  const variant = useFlag("new-paywall", "control");
  const track = useTrack();
  return <button onClick={() => track("purchase_tapped", { variant })}>Subscribe</button>;
}

export function Root() {
  return (
    <PulsoProvider client={pulso}>
      <PulsoErrorBoundary fallback={({ reset }) => <button onClick={reset}>Retry</button>}>
        <Paywall />
      </PulsoErrorBoundary>
    </PulsoProvider>
  );
}
```

The browser integration collects available Web Vitals, including LCP, INP, CLS, FCP and TTFB. It records session progress and attempts a keepalive flush when the document becomes hidden.

## React Native and Expo

For Expo Router, see [automatic instrumentation](integrations.md#expo-router). For manual setup, provide the storage adapter, app lifecycle and build information.

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { AppState, Platform } from "react-native";
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://pulso.example.com",
  publicKey: "pk_…",
  storage: AsyncStorage,
  appState: AppState,
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    platform: Platform.OS,
    updateId: Updates.updateId,
    runtimeVersion: Updates.runtimeVersion,
    channel: Updates.channel,
  },
  device: { model: Device.modelName, os: Platform.Version },
});
```

Call `pulso.screen("Home")` on navigation and `pulso.markAppReady()` when the first useful screen is ready. Use template routes to avoid including personal information.

Pulso captures unhandled JavaScript errors through ErrorUtils and supports unhandled promise rejections in Hermes. AsyncStorage may lose a pending write if the process exits immediately. A synchronous adapter such as `mmkvStorage(store)` reduces that risk.

## Node.js

```ts
const pulso = createPulso({ endpoint, publicKey, app: { version, platform: "node" } });
pulso.captureException(error, { tags: { job: "sync" } });
await pulso.flush();
pulso.close();
```

Pulso uses `uncaughtExceptionMonitor` so the process keeps its usual exit behavior. Provide synchronous disk storage to preserve fatal errors across restarts.

## Client API

| Method                                                                            | Purpose                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `track(name, props?)`, `screen(name, props?)`                                     | Record a product event or screen view                                    |
| `screenDuration(name, ms)`                                                        | Record foreground time without another screen view                       |
| `setSuperProperties(props)`                                                       | Add properties to subsequent events and views                            |
| `trackCampaign(campaign)`, `campaignFromUrl(url)`                                 | Record where an app open came from ([attribution](attribution.md))       |
| `identify(userId, traits?)`                                                       | Associate prior anonymous activity with the user and refresh flags       |
| `reset()`                                                                         | Sign out, rotate the anonymous ID and start a new session                |
| `linkRevenueCat(appUserId)`                                                       | Link a RevenueCat customer ID                                            |
| `getFlag(key, fallback?)`, `isEnabled(key)`, `subscribe(fn)`                      | Read feature flags or observe changes                                    |
| `captureException(error, options?)`, `captureMessage(message)`                    | Report errors with optional tags, extra context or grouping fingerprints |
| `addBreadcrumb({ category, message, data })`                                      | Attach context to subsequent errors                                      |
| `startSpan(name).end()`, `measure(name, fn)`, `recordMetric(name, value, unit)`   | Record performance measurements                                          |
| `markAppReady({ startedAt })`                                                     | Record `app.start` once. The argument is optional.                       |
| `beginSpan(name, attrs?, parent?)`, `span.child(name)`, `startScreenLoad(screen)` | Record spans in a W3C trace. See [performance](performance.md).          |
| `startRequest(method, url, parent?)`                                              | Measure a request; add `headers` and call `end(status)`                  |
| `sendFeedback`, `requestFeature`, `reportBug`                                     | Submit feedback. Offline submissions return `{ queued: true }`.          |
| `getConsent()`, `setConsent(changes)`, `onConsentChange(fn)`                      | Read, update or observe collection preferences                           |
| `setAnalytics(bool)`, `setErrorReporting(bool)`                                   | Toggle analytics and error reporting individually                        |
| `flush({ keepalive })`, `close()`                                                 | Attempt delivery or release resources. Await flush before closing.       |

React exports include `usePulso`, `useFlag`, `useFlags`, `useScreen`, `useTrack`, `useFeedback`, `useFeatureRequest` and `useBugReport`. Feedback hooks expose the states `idle`, `sending`, `sent`, `queued` and `error`.

### Typed flags

```ts
import "@vdymirlabs/pulso";
declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}
```

## Privacy and sampling

```ts
createPulso({
  endpoint,
  publicKey,
  consent: { analytics: false, performance: false, crashes: true },
  anonymousId: false,
  errorSampleRate: 0.5,
  maxErrorsPerMinute: 30,
  eventSampleRates: { scroll: 0.05 },
  ignoreErrors: [/ResizeObserver loop/],
  performance: { sampleRate: 0.2 },
  beforeSend(event) {
    if (event.kind === "track" && event.props) delete event.props.email;
    return event;
  },
});
```

Return `null` from `beforeSend` to discard an event. Use opaque internal identifiers instead of email addresses. See [collection controls](integrations.md#privacy-and-environments) for consent boundaries.

## Network contract

All SDK requests use POST with `?key=pk_…`. The default body is JSON sent as `text/plain`. User IDs travel in the body. Enable `compression: true` only after updating the server. Eligible ingestion batches may use `&gzip=1` and a gzip body.

| Path           | Request body                                                  | Response                                     |
| -------------- | ------------------------------------------------------------- | -------------------------------------------- |
| `/v1/ingest`   | `{ device?, events: PulsoEvent[] }` up to 200 events and 1 MB | `{ accepted, rejected }`                     |
| `/v1/flags`    | `{ context, etag? }`                                          | `{ flags, etag }` or `{ notModified: true }` |
| `/v1/feedback` | `{ id, kind, message, … }`                                    | `{ id }` or HTTP 422 with a message          |

Event IDs allow the server to deduplicate retries. The SDK treats unexpected HTML responses from captive portals as delivery failures.
