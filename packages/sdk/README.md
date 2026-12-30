# @vdymirlabs/pulso

English · [Español](https://github.com/Vdymir/pulso/blob/main/packages/sdk/README.es.md)

The core JavaScript SDK for [Pulso](https://github.com/Vdymir/pulso), a self-hosted, open-source app analytics platform. One dependency-free client records product events, screen views, sessions, errors, performance spans with W3C trace context, user feedback and survey answers, and reads feature flags and surveys, in browsers, React Native, Expo and Node.js. It batches events, keeps an offline queue when storage is available and retries failed deliveries. Use it on its own, or together with the optional integrations such as [`@vdymirlabs/pulso-react`](https://www.npmjs.com/package/@vdymirlabs/pulso-react).

## Prerequisites

- **Runtime:** a modern browser (ES2022), React Native or Expo (Hermes), or Node.js 18 or later. The SDK needs a global `fetch`, or pass your own with the `fetch` option.
- **React (optional):** React 18 or later, only if you use the `@vdymirlabs/pulso/react` hooks.
- **A running Pulso server.** Run it locally or deploy it with Docker as described in [Run locally](https://github.com/Vdymir/pulso#run-locally) and [Deploy](https://github.com/Vdymir/pulso#deploy).
- **An app public key.** In the Pulso dashboard, select **New app** and copy its public key (`pk_...`) from **Settings**.

> Clients only ever use the public key. Never put the admin token, an API token (`pat_...`), the RevenueCat webhook authorization (`rcw_...`) or any secret key in app code: `createPulso` refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and returns a disabled client that makes no requests.

## Installation

```sh
npm install @vdymirlabs/pulso
bun add @vdymirlabs/pulso
pnpm add @vdymirlabs/pulso
yarn add @vdymirlabs/pulso
```

The core package has no runtime dependencies. In React Native without Expo Router, also install a storage backend such as `@react-native-async-storage/async-storage` or `react-native-mmkv`. Keep every `@vdymirlabs/pulso*` package on the same version.

You can also let the CLI detect your package manager, install the packages and write a `pulso.ts` file: `npx @vdymirlabs/pulso-cli init --test`.

## Step-by-step setup

1. **Create one client** in its own module and import it when the app starts. A missing endpoint or key, or `enabled: false`, returns a disabled client with the same API.

   ```ts
   // pulso.ts
   import { createPulso } from "@vdymirlabs/pulso";

   export const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     app: { version: "1.4.0", buildNumber: "42" }, // lets crash reports match the exact build
     defaults: { "new-paywall": "control" }, // local flag values until the server answers
   });
   ```

2. **Ask for consent** if your app needs opt-in. Start with collection off and turn it on when the user agrees.

   ```ts
   const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     consent: { analytics: false, performance: false, crashes: true },
   });

   // later, after the user accepts
   pulso.setConsent({ analytics: true, performance: true });
   ```

3. **Identify the user** after sign-in with an opaque internal ID, never an email. Call `reset()` at sign-out.

   ```ts
   await pulso.identify("user_123", { plan: "pro" });
   // on sign-out
   await pulso.reset();
   ```

4. **Track screens and events.**

   ```ts
   pulso.screen("Progress");
   pulso.track("workout_completed", { minutes: 32 });
   pulso.setSuperProperties({ theme: "dark" }); // added to every later event and screen
   ```

5. **Report errors.** Unhandled errors are captured automatically. Report handled ones yourself:

   ```ts
   try {
     await syncWorkouts();
   } catch (error) {
     pulso.captureException(error, { tags: { job: "sync" } });
   }
   ```

6. **Flush before exit** in Node.js scripts, servers and tests. Browsers flush automatically when the page is hidden.

   ```ts
   await pulso.flush();
   pulso.close();
   ```

## Usage

### Feature flags

```ts
const variant = pulso.getFlag("new-paywall", "control"); // string
const maxUploadMb = pulso.getFlag("max-upload-mb", 10); // number
const darkMode = pulso.isEnabled("dark-mode"); // boolean, false when unknown
const unsubscribe = pulso.subscribe(() => console.log(pulso.getFlags()));
await pulso.refreshFlags();
```

Type flags once for the whole app with declaration merging. When you also pass `defaults`, give `createPulso` the registered type, or it infers the flags from `defaults` alone:

```ts
import { createPulso, type RegisteredFlags } from "@vdymirlabs/pulso";

declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}

export const pulso = createPulso<RegisteredFlags>({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  defaults: { "new-paywall": "control" },
});
const variant = pulso.getFlag("new-paywall"); // "control" | "v2"
```

### Remote config

Opt-in values the dashboard publishes per app and environment, separate from flags. Add the `config()` module to a [`createClient`](#only-some-modules) client; apps without it make no config requests. Getters never throw and fall back to the defaults:

```ts
import { analytics, config, createClient, errors } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  modules: [
    analytics(), // a client only has the modules in this list
    errors(),
    config({
      configKey: "pck_demo", // the app/environment key from Remote Config, shown once
      defaults: { "checkout-new": false, greeting: "Hello", theme: { dark: true } },
    }),
  ],
});

pulso.getBoolean("checkout-new"); // boolean, false when unknown
pulso.getString("greeting"); // string, "" when unknown
pulso.getJson<{ dark?: boolean }>("theme", {}); // object or array, undefined when unknown
await pulso.refreshConfig();
```

The config key must start with `pck_`, created per app and environment in Remote Config; any other key disables the module without network requests. It caches the snapshot and ETag per endpoint, app and config key, revalidates with `If-None-Match`, refreshes at startup, on foreground and every five minutes (`refreshIntervalMs`, zero to never poll), and dedupes concurrent refreshes. See [Remote config](https://github.com/Vdymir/pulso/blob/main/docs/remote-config-sdk.md) for the getters, the React hooks and the typed registry.

### Errors and breadcrumbs

```ts
pulso.addBreadcrumb({ category: "cart", message: "Added item", data: { sku: "sku_1" } });
pulso.captureMessage("Payment provider timed out", { tags: { provider: "stripe" }, fingerprint: "payment-timeout" });
```

Options such as `ignoreErrors`, `errorSampleRate`, `maxErrorsPerMinute` and `captureUnhandled: false` control what is sent. Native crashes, Android ANRs and Apple hangs from earlier runs arrive through `captureNativeCrash`, which the `nativeCrashes()` integration of [`@vdymirlabs/pulso-native`](https://www.npmjs.com/package/@vdymirlabs/pulso-native) calls for you. Upload source maps, R8 mappings and dSYMs from CI so the server can symbolicate stacks.

### Performance and tracing

Startup, screen loads, requests and your own measurements are recorded as spans. Spans of one operation share a W3C trace and form a parent-child tree that the dashboard shows as a waterfall.

```ts
const load = pulso.startScreenLoad("Checkout"); // screen.load span
const request = pulso.startRequest("GET", "https://example.invalid/api/cart", load); // http.request, child of load
const res = await fetch("https://example.invalid/api/cart", { headers: request.headers });
request.end(res.status); // status 0 or 5xx marks the span as an error

const render = load.child("checkout.render");
render.end(); // returns the duration in milliseconds; only the first call records
load.end();

const sync = pulso.beginSpan("sync.run", { source: "push" }); // same as startSpan
sync.end({ items: 3 }, "error"); // attributes and status "ok" (default) or "error"

const profile = await pulso.measure("profile.fetch", () => fetch("https://example.invalid/api/profile"));
pulso.recordMetric("cache.size", 2048, "bytes"); // a plain metric, not a span
pulso.markAppReady(); // app.start span, once per launch
```

On the web the client also collects Web Vitals (LCP, INP, CLS, FCP and TTFB). Performance options:

```ts
createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  performance: {
    instrumentFetch: true, // record every fetch as an http.request span, except Pulso's own traffic
    sampleRate: 0.2, // keep 20% of traces, each one complete or absent
    tracePropagationTargets: ["https://example.invalid"], // origins that receive a traceparent header
  },
});
```

Trace propagation is off by default. A request gets only a `traceparent` header, and only when its origin exactly matches a listed origin (or a `RegExp` you pass) and analytics and performance consent are granted. A `traceparent` string can also be the parent of a span, for example `pulso.beginSpan("work", undefined, header)`. In web apps, allow `traceparent` in the CORS settings of your backend first, or the browser blocks the request. Read also about [sampling and redirects](https://pulso.vdymirlabs.com/docs/reference/distributed-traces/). See [`@vdymirlabs/pulso-performance`](https://www.npmjs.com/package/@vdymirlabs/pulso-performance) for JavaScript stall detection.

### Feedback

```ts
const result = await pulso.reportBug({ message: "The export button does nothing", metadata: { screen: "Reports" } });
if (result.queued) console.log("Saved offline, it will be sent later");
await pulso.requestFeature({ message: "Add a weekly summary email" });
```

### Surveys

[Surveys](https://github.com/Vdymir/pulso/blob/main/docs/surveys.md) are headless: Pulso delivers the questions and records the outcomes, and your app draws them. They need analytics consent.

```ts
const stop = pulso.onSurvey((survey) => openSurveySheet(survey)); // when track() records the survey's trigger event
pulso.surveyShown(survey.id); // once it is on screen
const status = await pulso.completeSurvey(survey.id, { nps: 9, uses: ["Charts"] }); // "sent", "queued", "dropped" or "ignored"
pulso.dismissSurvey(survey.id); // closed without finishing
const surveys = await pulso.surveys(); // every survey this person may see now, including those without a trigger
```

Outcomes are saved on the device and retried until the server answers. Completed and dismissed surveys are never offered again on the device. In React, `useSurvey()` from `@vdymirlabs/pulso/react` returns `{ survey, shown, dismiss, complete }`.

If the server throttles the client (429 or 503 with a `Retry-After` in whole seconds), nothing queued (events, feedback, survey outcomes) is sent until that time passes, one hour at most; sending then resumes by itself.

### Campaign attribution

```ts
import { campaignFromUrl } from "@vdymirlabs/pulso";

const campaign = campaignFromUrl(window.location.href); // keeps only the utm_* values, never the URL
if (campaign) pulso.trackCampaign(campaign);
```

### Autocapture

Off by default. `autocapture: true` turns on everything that applies to the platform; an object turns on only the switches set to `true`.

```ts
const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  autocapture: { screens: true, lifecycle: true, clicks: true },
});
```

- `screens` (browsers): a screen view per `location.pathname` on load and on history changes, with IDs replaced by `:id`. Never the query or hash.
- `lifecycle` (React Native with `appState`): `app_installed`, `app_updated`, `app_opened` and `app_backgrounded`.
- `clicks` (browsers): `element_clicked` with only the tag, `data-pulso` name, element ID and route. Never text, links or input values. Add `data-pulso-ignore` to skip a part of the page.

Autocaptured events follow analytics consent, sampling and `beforeSend`. See [Autocapture](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md#autocapture).

### Typed events and environments

```ts
import { createTypedPulso, forEnvironment } from "@vdymirlabs/pulso";

type Events = { paywall_viewed: { source: "home" | "settings" } };
const typed = createTypedPulso<Events>({ endpoint: "https://pulso.example.invalid", publicKey: "pk_demo" });
typed.track("paywall_viewed", { source: "home" });

// One app and public key per environment
const env = forEnvironment(
  "staging",
  { dev: "pk_demo_dev", staging: "pk_demo_staging", prod: "pk_demo" },
  { endpoint: "https://pulso.example.invalid" },
);
```

### React Native and Expo

Pass a storage adapter and `AppState` so the queue survives restarts and sessions follow foreground and background. With Expo Router, prefer [`@vdymirlabs/pulso-expo`](https://www.npmjs.com/package/@vdymirlabs/pulso-expo).

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform } from "react-native";
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  storage: AsyncStorage, // or mmkvStorage(mmkv) for synchronous writes
  appState: AppState,
  app: { version: "1.4.0", platform: Platform.OS },
});
```

### Only some modules

`createPulso` has everything. `createClient` takes the modules the app uses, and the rest is neither in the bundle nor in the client:

```ts
import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  modules: [errors(), flags({ defaults: { "new-paywall": "control" } })],
});
```

The modules are `errors()`, `analytics()`, `performance()`, `flags()`, `feedback()` and, opt-in, `config()` for remote values. Each takes its options from the ones of `createPulso`, for example `performance({ instrumentFetch: true })`. `errors()` sends no sessions, so there is no crash-free rate, unless you pass `errors({ sessions: true })`. For errors alone, use [`@vdymirlabs/pulso-errors`](https://www.npmjs.com/package/@vdymirlabs/pulso-errors). See [Modules](https://github.com/Vdymir/pulso/blob/main/docs/modules.md).

### Subpath exports

| Import                          | Standalone package              | Contents                                         |
| ------------------------------- | ------------------------------- | ------------------------------------------------ |
| `@vdymirlabs/pulso/modules`     | None                            | `createClient` and the modules                   |
| `@vdymirlabs/pulso/errors`      | `@vdymirlabs/pulso-errors`      | `createErrors()`, error tracking on its own      |
| `@vdymirlabs/pulso/react`       | `@vdymirlabs/pulso-react`       | Provider, hooks and error boundary               |
| `@vdymirlabs/pulso/performance` | `@vdymirlabs/pulso-performance` | `stalls()` and low-level Web Vitals/fetch timing |
| `@vdymirlabs/pulso/experiments` | `@vdymirlabs/pulso-experiments` | `useExperiment()` exposure tracking              |
| `@vdymirlabs/pulso/revenuecat`  | `@vdymirlabs/pulso-revenuecat`  | RevenueCat listener and purchase wrappers        |
| `@vdymirlabs/pulso/devtools`    | `@vdymirlabs/pulso-devtools`    | `<Debugger>` event inspector for `debug` builds  |

## Privacy and consent

- Analytics, crashes and performance are **separate consent switches**: `consent: { analytics, crashes, performance }` at creation, then `setConsent()`, `getConsent()` and `onConsentChange()`. The JavaScript SDK grants all three by default. Performance also requires analytics: without both, no span is recorded and no `traceparent` header is added.
- Without analytics consent, errors are sent without a session, so they never count in crash-free rates.
- Revoking a category drops its queued events on the device. To send nothing at all before consent, create the client only after the user agrees.
- Redaction is on by default: sensitive keys (passwords, tokens, emails, phone numbers) and email addresses or bearer credentials in text are masked. Use `beforeSend` for product-specific rules, returning `null` to drop an event, and `anonymousId: false` to avoid a persistent anonymous ID.

## Documentation

- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Installation and integrations](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md)
- [Performance and tracing](https://github.com/Vdymir/pulso/blob/main/docs/performance.md)
- [ANRs, hangs and native stacks](https://github.com/Vdymir/pulso/blob/main/docs/native-diagnostics.md)
- [Native symbolication](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)
- [Campaign attribution](https://github.com/Vdymir/pulso/blob/main/docs/attribution.md)
- [Platform SDKs and typed events](https://github.com/Vdymir/pulso/blob/main/docs/platforms.md)
- [Keys in apps](https://github.com/Vdymir/pulso/blob/main/SECURITY.md#keys-in-apps)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/sdk/LICENSE)
