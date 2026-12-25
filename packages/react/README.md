# @vdymirlabs/pulso-react

React bindings for [Pulso](https://github.com/Vdymir/pulso), a self-hosted, open-source app analytics platform. It provides a `PulsoProvider`, hooks for screens, events, feature flags and feedback, and an error boundary that reports render errors with the component stack. Use it in React web apps and in React Native. For Expo Router apps, [`@vdymirlabs/pulso-expo`](https://www.npmjs.com/package/@vdymirlabs/pulso-expo) adds automatic screen and startup tracking on top. This package re-exports [`@vdymirlabs/pulso/react`](https://www.npmjs.com/package/@vdymirlabs/pulso), including everything from the core SDK.

## Prerequisites

- **React 18 or later** (the hooks use `useSyncExternalStore`), on the web or in React Native. No DOM access is required.
- **The core SDK**, `@vdymirlabs/pulso`, on the same version. It is installed as a dependency, but add it to your app to import from it directly and to type flags.
- **A running Pulso server.** Run it locally or deploy it with Docker as described in [Run locally](https://github.com/Vdymir/pulso#run-locally) and [Deploy](https://github.com/Vdymir/pulso#deploy).
- **An app public key.** In the Pulso dashboard, select **New app** and copy its public key (`pk_...`) from **Settings**.

> Clients only ever use the public key. Never put the admin token, an API token or any other secret in app code: the SDK refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and stays disabled.

## Installation

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-react react
bun add @vdymirlabs/pulso @vdymirlabs/pulso-react react
pnpm add @vdymirlabs/pulso @vdymirlabs/pulso-react react
yarn add @vdymirlabs/pulso @vdymirlabs/pulso-react react
```

## Step-by-step setup

1. **Create the client outside React**, so errors thrown before the first render are captured too.

   ```ts
   // pulso.ts
   import { createPulso } from "@vdymirlabs/pulso";

   export const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     app: { version: "1.4.0" },
     defaults: { "new-paywall": "control" },
   });
   ```

2. **Wrap the app** in `PulsoProvider`, with an error boundary inside it.

   ```tsx
   import { PulsoErrorBoundary, PulsoProvider } from "@vdymirlabs/pulso-react";
   import { pulso } from "./pulso";

   export function Root() {
     return (
       <PulsoProvider client={pulso}>
         <PulsoErrorBoundary fallback={({ reset }) => <button onClick={reset}>Try again</button>}>
           <App />
         </PulsoErrorBoundary>
       </PulsoProvider>
     );
   }
   ```

3. **Record screens and events** from components.

   ```tsx
   import { useFlag, useScreen, useTrack } from "@vdymirlabs/pulso-react";

   function Paywall() {
     useScreen("Paywall");
     const variant = useFlag("new-paywall", "control");
     const track = useTrack();
     return <button onClick={() => track("purchase_tapped", { variant })}>Subscribe</button>;
   }
   ```

4. **Identify, ask for consent and sign out** with the client from `usePulso()`.

   ```tsx
   import { usePulso } from "@vdymirlabs/pulso-react";

   function ConsentBanner() {
     const pulso = usePulso();
     return <button onClick={() => pulso.setConsent({ analytics: true, performance: true })}>Accept analytics</button>;
   }

   function SignOutButton() {
     const pulso = usePulso();
     return <button onClick={() => void pulso.reset()}>Sign out</button>;
   }
   ```

## Usage

| Export                                                   | Purpose                                                                            |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `PulsoProvider`                                          | Makes a client available to hooks. Mount one at the root                           |
| `usePulso()`                                             | Returns the client. Throws outside `PulsoProvider`                                 |
| `useScreen(name, props?)`                                | Records a screen view on mount and when `name` changes                             |
| `useTrack()`                                             | Stable `track(name, props?)` callback for event handlers                           |
| `useFlag(key, fallback?)`, `useFlags()`                  | Read flags and rerender when they change                                           |
| `useFeedback()`, `useBugReport()`, `useFeatureRequest()` | Submit feedback with `idle`, `sending`, `sent`, `queued` and `error` states        |
| `useSurvey()`                                            | The survey to show after its trigger event, with `shown`, `dismiss` and `complete` |
| `PulsoErrorBoundary`                                     | Reports render errors and renders `fallback`                                       |

### Feature flags

```tsx
function UploadLimit() {
  const maxMb = useFlag("max-upload-mb", 10); // number
  const flags = useFlags(); // every flag, read-only
  return (
    <p>
      Up to {maxMb} MB ({Object.keys(flags).length} flags loaded)
    </p>
  );
}
```

### Feedback forms

`send` never throws. It returns `{ ok: true, queued, id }` or `{ ok: false, error }`, and a double tap reuses the request in flight.

```tsx
import { useBugReport } from "@vdymirlabs/pulso-react";

function ReportBug() {
  const { send, state, error, isSending } = useBugReport();
  if (state === "sent" || state === "queued") return <p>Thanks for the report</p>;
  return (
    <>
      <button disabled={isSending} onClick={() => void send({ message: "Checkout button does nothing" })}>
        Report a bug
      </button>
      {error && <p>{error.message}</p>}
    </>
  );
}
```

Bug reports include the recent errors and breadcrumbs. Pass `screenshot` as a data URL to attach an image.

### Surveys

`useSurvey()` holds the [survey](https://github.com/Vdymir/pulso/blob/main/docs/surveys.md) that `onSurvey` opened when `track` recorded its trigger event, or null. `dismiss()` and `complete(answers)` record the outcome and move on to the next triggered survey, if any. Use it once, in the component that draws surveys.

```tsx
import { useEffect } from "react";
import { useSurvey } from "@vdymirlabs/pulso-react";

function SurveySheet() {
  const { survey, shown, dismiss, complete } = useSurvey();
  useEffect(() => {
    if (survey) shown(); // reported once per survey
  }, [survey, shown]);
  if (!survey) return null;
  return <MySurveyForm survey={survey} onClose={dismiss} onSubmit={(answers) => complete(answers)} />;
}
```

`complete` resolves with `"sent"`, `"queued"`, `"dropped"` or `"ignored"`. Answers are keyed by question ID: a whole number for `rating` and `nps`, a string for `single` and `text`, and a list of choices for `multiple`.

### Ready-to-use survey UI (web)

On the web, the optional `@vdymirlabs/pulso-react/surveys` subpath draws surveys for you: all five question types, required checks, keyboard and screen reader support, and English or Spanish texts. It records `surveyShown`, `dismissSurvey` and `completeSurvey` through the client and follows analytics consent. The main entry point doesn't load it, so React Native apps are unaffected.

```tsx
import { PulsoSurvey } from "@vdymirlabs/pulso-react/surveys";

<PulsoProvider client={pulso}>
  <App />
  <PulsoSurvey locale="es" />
</PulsoProvider>;
```

See the [survey UI guide](https://github.com/Vdymir/pulso/blob/main/docs/survey-ui-react.md) for options, styling and labels.

### Error boundary

```tsx
<PulsoErrorBoundary fallback={<p>Something went wrong</p>} captureOptions={{ tags: { area: "settings" } }}>
  <Settings />
</PulsoErrorBoundary>
```

Errors are reported as unhandled with the tag `mechanism: "ErrorBoundary"` and the React component stack. `fallback` can be a node or a function receiving `{ error, reset }`.

### Screen load spans

`useScreen` records the screen view. To measure how long a screen takes to show its content, start a `screen.load` span and end it when the data is on screen. Requests started with the span as parent appear under it in the trace.

```tsx
import { useEffect, useState } from "react";
import { usePulso } from "@vdymirlabs/pulso-react";

function Orders() {
  const pulso = usePulso();
  const [orders, setOrders] = useState<string[] | null>(null);
  useEffect(() => {
    const load = pulso.startScreenLoad("Orders");
    const request = pulso.startRequest("GET", "https://example.invalid/api/orders", load);
    fetch("https://example.invalid/api/orders", { headers: request.headers })
      .then(async (res) => {
        request.end(res.status);
        setOrders((await res.json()) as string[]);
        load.end();
      })
      .catch(() => {
        request.end(0);
        load.end({}, "error");
      });
  }, [pulso]);
  return (
    <ul>
      {orders?.map((order) => (
        <li key={order}>{order}</li>
      ))}
    </ul>
  );
}
```

## Privacy and consent

Hooks follow the client's consent: analytics, crashes and performance are separate switches set with `consent` in `createPulso` and changed with `setConsent()`. With analytics off, `useScreen` and `useTrack` send nothing. Spans need both analytics and performance consent. The error boundary reports only when crash reporting is allowed. Use opaque IDs and route templates instead of personal data in screen names and event properties.

## Documentation

- [SDK reference: React on the web](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md#react-on-the-web)
- [Installation and integrations](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md)
- [Surveys](https://github.com/Vdymir/pulso/blob/main/docs/surveys.md) and the [survey UI for the web](https://github.com/Vdymir/pulso/blob/main/docs/survey-ui-react.md)
- [Performance and tracing](https://github.com/Vdymir/pulso/blob/main/docs/performance.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)
- [Core SDK on npm](https://www.npmjs.com/package/@vdymirlabs/pulso)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/react/LICENSE)
