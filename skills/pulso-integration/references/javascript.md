# JavaScript, React (web) and Node.js

Package: `@vdymirlabs/pulso` (zero runtime dependencies). Subpath exports: `@vdymirlabs/pulso/react`,
`@vdymirlabs/pulso/performance`, `@vdymirlabs/pulso/revenuecat`, `@vdymirlabs/pulso/devtools`, `@vdymirlabs/pulso/experiments`.
`@vdymirlabs/pulso-react`, `@vdymirlabs/pulso-revenuecat`, `@vdymirlabs/pulso-performance`, `@vdymirlabs/pulso-experiments` and `@vdymirlabs/pulso-devtools`
are thin re-exports of those subpaths. For React Native/Expo use `expo-react-native.md` instead.

## Install

The packages are on npm. In the app directory, the CLI detects the package manager, installs the
packages and writes `pulso.ts` or `pulso.mjs`:

```sh
npx @vdymirlabs/pulso-cli init --endpoint https://example.invalid --key pk_demo --test
```

CLI flags: `--dry-run` (preview), `--skip-install`, `--lang es`, `--test` (sends a real `pulso_test`
event). It refuses to overwrite an existing `pulso.ts`/`pulso.mjs`. Manual alternative:
`npm install @vdymirlabs/pulso` (plus any integration package, all on the same version).

Only to test unreleased changes from a Pulso checkout (`PULSO_REPO`): build and pack the packages as
in `docs/integrations.md` → Install from source, then add `--local "$PULSO_REPO/dist/packages"`.

## Initialize once

```ts
// src/pulso.ts — import this module once at startup
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: import.meta.env.VITE_PULSO_ENDPOINT, // e.g. https://example.invalid
  publicKey: import.meta.env.VITE_PULSO_PUBLIC_KEY, // pk_… (never an API or admin token)
  app: { version: "1.4.0" },
  debug: import.meta.env.DEV,
  defaults: { "new-paywall": "control" }, // local flag defaults
  performance: { instrumentFetch: true, sampleRate: 0.2 },
  consent: { analytics: false, performance: false, crashes: true }, // until the user opts in
});
```

A missing endpoint/key, a secret (`sk_`, `pat_`, `rcw_` or `Bearer ` prefix), or `enabled: false`
returns a disabled client (no requests, flags return local defaults) — useful for tests. Unhandled
errors are captured by default (`captureUnhandled` defaults to on). For separate environments register one Pulso app per
environment and use `forEnvironment(env, { dev: "pk_demo", staging: "pk_demo", prod: "pk_demo" }, { endpoint })`.

## Release, deployment and environment

Every client takes `deployment: { releaseId, deploymentId, environment }`, all optional. Pass values from CI, leave out
what the app cannot know and never guess. Do not send the commit. In Expo, an update can be promoted between channels
as the same export, so do not write `environment` into the JavaScript: use `Updates.channel` when channels are named
after environments, and leave `deploymentId` out because `updateId` already names the update.

## Only some modules

Ask what the app wants to track. If it is not everything, install only that. `pulso.track` and the
rest do not exist in a client without their module. Run `npx @vdymirlabs/pulso-cli init --only errors`
(or `--only errors,flags`), or write it by hand:

```ts
// Errors alone: npm install @vdymirlabs/pulso-errors
import { createErrors } from "@vdymirlabs/pulso-errors";
export const pulso = createErrors({ endpoint: "https://example.invalid", publicKey: "pk_demo" });
```

```ts
// Any other set. Modules: errors(), analytics(), performance(), flags(), feedback()
import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";
export const pulso = createClient({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  modules: [errors(), flags({ defaults: { "new-paywall": "control" } })],
});
```

Errors alone sends no sessions, so there is no crash-free rate; `createErrors({ sessions: true })` adds
them. Use `PulsoErrorBoundary` from `@vdymirlabs/pulso-errors/react` with `client={pulso}`. In React
Native pass `storage`, `appState` and `app` yourself: `@vdymirlabs/pulso-expo` brings the whole SDK.
Choose the same modules for the app in the dashboard, under **Settings → Modules**.

## React provider, screens, events, flags, errors

```tsx
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useTrack } from "@vdymirlabs/pulso/react";
import { pulso } from "./pulso";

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

Router-driven screens (React Router example). IDs and UUIDs in paths become `[id]` automatically;
use `normalizeScreen` / `excludeScreens` in options for anything else identifying.

```tsx
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { pulso } from "./pulso";

export function ScreenTracker() {
  const { pathname } = useLocation();
  useEffect(() => pulso.screen(pathname), [pathname]);
  return null;
}
```

Autocapture (opt-in, off by default) can replace the tracker above in browsers. Ask the user before
turning it on and pick only the switches they want:

```ts
export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  autocapture: { screens: true, clicks: true }, // `true` turns on everything for the platform
});
```

- `screens`: a screen view per `location.pathname` on load and on history changes. Numeric, UUID,
  long hex and email-like segments become `:id`, then `normalizeScreen`/`excludeScreens` apply. Do not
  also call `pulso.screen()` or `useScreen` for the same pages.
- `clicks`: `element_clicked` with only `tag`, `name` (the `data-pulso` attribute), `id` and `route`;
  never text, `href` or input values. Mark private areas with `data-pulso-ignore`.
- `lifecycle` applies only to React Native with `appState` (see `expo-react-native.md`).

Autocaptured events follow analytics consent, sampling and `beforeSend` like manual ones.

Other hooks: `usePulso`, `useFlags`, `useFeedback`, `useFeatureRequest`, `useBugReport`, `useSurvey`.
Experiments: `useExperiment("paywall_v2")` from `@vdymirlabs/pulso/experiments` at the point of exposure
(tracks `experiment_exposure`).

Typed flags:

```ts
import "@vdymirlabs/pulso";
declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}
```

## Consent

```ts
pulso.setConsent({ analytics: true, performance: true }); // partial update
pulso.getConsent(); // { analytics, crashes, performance }
pulso.onConsentChange((c) => saveConsent(c));
```

Persist the user's choice yourself and pass it as `consent` at creation. Revoking a category drops
its queued events. Performance requires analytics. To send nothing at all before consent, defer
`createPulso` until the user agrees.

## Identity

```ts
await pulso.identify(user.id, { plan: "pro" }); // opaque internal ID; refreshes flags
// ...
await pulso.reset(); // on logout: new anonymous ID and session
```

Await `identify()` before recording activity for a newly signed-in account.

## Surveys (only if the user wants in-app surveys)

Surveys are created in the dashboard (**Surveys**); the app draws them with its own components. They
need analytics consent. Mount one survey component near the root:

```tsx
import { useEffect } from "react";
import { useSurvey } from "@vdymirlabs/pulso/react";

export function SurveySheet() {
  const { survey, shown, dismiss, complete } = useSurvey(); // fed by onSurvey after the trigger event
  useEffect(() => {
    if (survey) shown();
  }, [survey, shown]);
  if (!survey) return null;
  return <SurveyForm survey={survey} onClose={dismiss} onSubmit={(answers) => complete(answers)} />;
}
```

Without React: `pulso.onSurvey((survey) => …)` returns a stop function; then
`pulso.surveyShown(id)`, `pulso.dismissSurvey(id)` or `await pulso.completeSurvey(id, answers)`
(`"sent" | "queued" | "dropped" | "ignored"`). `await pulso.surveys()` lists every survey the person may see,
including those without a trigger event. Answers are keyed by question ID: a whole number for `rating`
(1-5) and `nps` (0-10), a string for `single` and `text`, a list of choices for `multiple`. Render the
questions in order and draw `single`/`multiple` from `question.choices`. See `docs/surveys.md`.

## Errors, breadcrumbs, performance

```ts
pulso.captureException(error, { tags: { feature: "checkout" }, extra: { step: 2 } });
pulso.addBreadcrumb({ category: "ui", message: "Tapped pay" });
const span = pulso.startSpan("load_feed");
span.end();
await pulso.measure("sync", () => syncAll());
pulso.markAppReady(); // records app.start once

// Traces: a screen load with a child request. Add request.headers to the call.
const load = pulso.startScreenLoad("Checkout");
const request = pulso.startRequest("GET", "https://api.example.invalid/cart", load);
const res = await fetch("https://api.example.invalid/cart", { headers: request.headers });
request.end(res.status);
load.end();
```

`traceparent` is only added for origins in `performance.tracePropagationTargets` (empty by default)
and only with analytics and performance consent. With `instrumentFetch: true` every `fetch` becomes an
`http.request` span automatically. See `docs/performance.md`. Before you list an origin, check that the
backend allows `traceparent` in `Access-Control-Allow-Headers`, or browsers block the request, and that its
OpenTelemetry sampler is not `parentbased_*`, which keeps every request of the app. To see both sides in
Pulso, follow `docs/distributed-traces.md`.

Web Vitals (LCP, INP, CLS, FCP, TTFB) are collected in browsers. Use `beforeSend(event)` to drop
(`return null`) or scrub events; default redaction already masks common secret keys, emails and
bearer tokens.

## Flush

Browsers: the SDK flushes with `keepalive` when the document becomes hidden — nothing to add.
Node.js / scripts / serverless:

```ts
import { createPulso } from "@vdymirlabs/pulso";
const pulso = createPulso({ endpoint, publicKey, app: { version, platform: "node" } });
pulso.captureException(error, { tags: { job: "sync" } });
await pulso.flush();
pulso.close();
```

Node uses `uncaughtExceptionMonitor`, so the process keeps its normal exit behaviour. Provide
synchronous disk storage (`storage` option, `getItem`/`setItem`/`removeItem`) to keep fatal errors
across restarts.

## Debugging and source maps

With `debug: true`, mount `<Debugger client={pulso} />` from `@vdymirlabs/pulso/devtools` (pass
`language="es"` for Spanish). Disable debug in production.

Upload flat v3 source maps from CI only — `PULSO_API_TOKEN` (an API token with only the `sourcemaps`
scope, limited to the app) lives in the CI environment, never in the bundle:

```sh
npx @vdymirlabs/pulso-cli upload-map --endpoint https://example.invalid \
  --app APP_ID --release VERSION --platform web --file index-3f9a1c.js --map ./dist/assets/index-3f9a1c.js.map
```

`--file` is a bare filename (no `/`) that must match the last path segment in stack traces;
`--release` must equal the reported app version (`app.version`) and `--platform` the reported
platform. `APP_ID` is the app's ID in the dashboard URL/Settings.
