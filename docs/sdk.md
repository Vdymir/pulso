# Pulso SDK

English · [Español](sdk.es.md) · [Installation and integrations](integrations.md)

`@vdymirlabs/pulso` works in browsers, React Native, Expo and Node.js. Create the client once outside your UI. A missing endpoint or public key, or `enabled: false`, returns a disabled client with local flag defaults. Disabled clients do not make requests or install handlers. Use only the app's public key (`pk_…`): the SDK refuses values starting with `sk_`, `pat_`, `rcw_` or `Bearer `, logs `[pulso] disabled:` with only the prefix and stays disabled. See [Keys in apps](../SECURITY.md#keys-in-apps).

`createPulso` has every module. To bundle only some, such as errors, see [Install only what you use](modules.md#install-only-what-you-use).

## React on the web

```tsx
import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useTrack } from "@vdymirlabs/pulso/react";

const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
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
  endpoint: "https://pulso.example.invalid",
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

Add `deployment` to record the [release, deployment and environment](deployment-context.md) of each event. In Expo, don't write the environment into the JavaScript of an update that you promote between channels.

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

## Autocapture

**Reserved names.** Pulso filters properties on `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked` even when autocapture is off. This applies to manual `track` calls too. Only the documented fields survive. If you use these names for custom events, rename them before upgrading and update any funnels and survey triggers that use them. A screen with the same name is unaffected.

Autocapture records screens, app lifecycle and clicks without manual calls. It is off by default: without the `autocapture` option the SDK sends exactly what it sent before. The Swift, Android, Flutter and Kotlin Multiplatform equivalents are in [platforms](platforms.md#autocapture).

```ts
const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  autocapture: true, // or { screens: true, lifecycle: true, clicks: true }
});
```

`true` turns on every switch that applies to the platform. An object turns on only the switches set to `true`.

| Switch      | Where                                  | What it records                                                                                                                                                                           |
| ----------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screens`   | Browsers                               | A `screen` event named after `location.pathname`, on load and when `pushState`, `replaceState` or `popstate` changes the path. A screen with the same name as the previous one is skipped |
| `lifecycle` | React Native and Expo, with `appState` | `app_installed` and `app_updated` (`version`, `build`, `previousVersion`, `previousBuild`), `app_opened` (`fromBackground`) and `app_backgrounded`. Never on the web                      |
| `clicks`    | Browsers                               | `element_clicked` for links, buttons, `input[type=button\|submit\|reset]`, `[role=button]` and `[data-pulso]` elements, with only `tag`, `name`, `id` and `route`                         |

**Screens.** Path segments that are numeric, UUIDs, hexadecimal of 16 or more characters, or contain `@` become `:id`, so `/users/42/orders` is recorded as `/users/:id/orders`. `excludeScreens` and `normalizeScreen` then apply to that name, as they do to `screen()`. Query strings and hashes are never sent. React Native has no automatic screens: keep calling `pulso.screen()` from your navigation listener, `useScreen`, or the [Expo Router integration](integrations.md#expo-router).

**Lifecycle.** `app_opened` has `fromBackground: false` on a cold start and `true` on every return to the foreground. The SDK keeps running its own background handling, so sessions and keepalive flushes work as before. Once per launch it compares `app.version` and `app.buildNumber` with the values it stored last time:

- No stored value and no earlier Pulso data on the device: `app_installed`.
- No stored value, but the app already used Pulso before you turned autocapture on: nothing, so upgrading never reports false installs.
- A different value: `app_updated`.

It then stores the current value. Without `app.version` there is no install or update detection. With [Expo](integrations.md#expo-router), `createExpoPulso` already passes `appState`; turn off its `opens` and `install` switches if you use lifecycle autocapture, so opens are not counted twice.

**Clicks.** Add `data-pulso="checkout"` to name an element: the value is sent as `name`. A click inside `data-pulso-ignore` is never recorded:

```html
<button data-pulso="checkout">Pay</button>
<div data-pulso-ignore><button>Delete my account</button></div>
```

**Privacy.** Autocaptured events are analytics: they need analytics consent and follow `eventSampleRates`, `beforeSend` and sessions like manual events.

- Screens send the normalized path only, never the query string, hash or full URL.
- Lifecycle events send only the props listed above. Click events send only the lowercase tag name, the `data-pulso` value, the element ID and the current screen name.
- Text content, `href`, input values, classes, other attributes and super properties are never sent with lifecycle and click events.
- Each value is trimmed and cut to 100 characters, and a value that contains `@` or `://` is dropped. The server applies the same rules.

## Client API

| Method                                                                             | Purpose                                                                                       |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `track(name, props?)`, `screen(name, props?)`                                      | Record a product event or screen view                                                         |
| `screenDuration(name, ms)`                                                         | Record foreground time without another screen view                                            |
| `setSuperProperties(props)`                                                        | Add properties to subsequent events and views                                                 |
| `trackCampaign(campaign)`, `campaignFromUrl(url)`                                  | Record where an app open came from ([attribution](attribution.md))                            |
| `identify(userId, traits?)`                                                        | Associate prior anonymous activity with the user and refresh flags                            |
| `reset()`                                                                          | Sign out, rotate the anonymous ID and start a new session                                     |
| `linkRevenueCat(appUserId)`                                                        | Link a RevenueCat customer ID                                                                 |
| `getFlag(key, fallback?)`, `isEnabled(key)`, `subscribe(fn)`                       | Read feature flags or observe changes                                                         |
| `getValue(key)`, `getBoolean(key, fallback?)`, `getString`, `getNumber`, `getJson` | Remote config. Needs the `config()` module: `createClient` or `createExpoPulso({ config })`   |
| `getValues()`, `onConfigChange(fn)`, `refreshConfig()`                             | List every config value, observe changes or ask the server again                              |
| `captureException(error, options?)`, `captureMessage(message)`                     | Report errors with optional tags, extra context or grouping fingerprints                      |
| `addBreadcrumb({ category, message, data })`                                       | Attach context to subsequent errors                                                           |
| `startSpan(name).end()`, `measure(name, fn)`, `recordMetric(name, value, unit)`    | Record performance measurements                                                               |
| `markAppReady({ startedAt })`                                                      | Record [`app.start`](performance.md#app-start) once.                                          |
| `beginSpan(name, attrs?, parent?)`, `span.child(name)`, `startScreenLoad(screen)`  | Record spans in a W3C trace. See [performance](performance.md).                               |
| `startRequest(method, url, parent?)`                                               | Measure a request; add `headers` and call `end(status)`                                       |
| `sendFeedback`, `requestFeature`, `reportBug`                                      | Submit feedback. Offline submissions return `{ queued: true }`.                               |
| `surveys()`, `onSurvey(fn)`                                                        | Get the surveys to show, or open one when `track` records its trigger ([surveys](surveys.md)) |
| `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, answers)`              | Record a survey outcome: `"sent"`, `"queued"`, `"dropped"` or `"ignored"`                     |
| `getConsent()`, `setConsent(changes)`, `onConsentChange(fn)`                       | Read, update or observe collection preferences                                                |
| `setAnalytics(bool)`, `setErrorReporting(bool)`                                    | Toggle analytics and error reporting individually                                             |
| `flush({ keepalive })`, `close()`                                                  | Attempt delivery or release resources. Await flush before closing.                            |

React exports include `usePulso`, `useFlag`, `useFlags`, `useScreen`, `useTrack`, `useFeedback`, `useFeatureRequest`, `useBugReport` and `useSurvey`. Feedback hooks expose the states `idle`, `sending`, `sent`, `queued` and `error`. `useSurvey()` returns `{ survey, shown, dismiss, complete }`: the survey that `onSurvey` opened, or null, and back to null after `dismiss()` or `complete(answers)`.

### Typed flags

```ts
import "@vdymirlabs/pulso";
declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}
```

### Remote config

Values the dashboard publishes per app and environment, separate from flags. Add the `config()` module to `createClient`, or pass `config` to `createExpoPulso`. See [Remote Config in your app](remote-config-sdk.md).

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

| Path           | Request body                                                  | Response                                             |
| -------------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| `/v1/ingest`   | `{ device?, events: PulsoEvent[] }` up to 200 events and 1 MB | `{ accepted, rejected }`                             |
| `/v1/flags`    | `{ context, etag? }`                                          | `{ flags, etag }` or `{ notModified: true }`         |
| `/v1/feedback` | `{ id, kind, message, … }`                                    | `{ id }` or HTTP 422 with a message                  |
| `/v1/config`   | GET with `x-pulso-config-key`, `If-None-Match` when cached    | 200 `{ version, values }`, enabled keys only, or 304 |

`/v1/config` is the one GET: it carries no `?key=` query and authenticates with the app/environment config key header instead, so browsers send a CORS preflight and the server must allow `OPTIONS` with those two headers. A 304 keeps the cached snapshot; a 200 always replaces it. A rollback publishes a new, higher `version`; a lower one means the server was restored from a backup.

Event IDs allow the server to deduplicate retries. The SDK treats unexpected HTML responses from captive portals as delivery failures.

When `/v1/ingest`, `/v1/feedback` or `/v1/surveys/responses` answers 429 or 503 with a `Retry-After` in whole seconds, the SDK sends nothing from those three queues until that time passes (one hour at most), not even from `flush()` or when the page closes, and then resumes by itself. Flags and survey fetches are not affected. The pause is kept in memory, and any other header value, such as a date, keeps the usual backoff. A custom `fetch` has to return the response headers.
