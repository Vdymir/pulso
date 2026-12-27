# Modules

[Español](modules.es.md)

Pulso has six modules. Each app uses the ones it needs, and the dashboard only shows their sections. An app that only wants error tracking sees **Overview**, **Errors**, **Releases** and its setup, and nothing else.

| Module        | Sections                                                      | Where its data comes from                              |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| `errors`      | Errors, Releases                                              | Crashes and exceptions that the SDK reports            |
| `analytics`   | Events, Funnels, Retention, Attribution, Users, Live, Reports | Events, screens and sessions that the SDK sends        |
| `performance` | Performance                                                   | Startup, screen and request timings that the SDK sends |
| `flags`       | Flags, and Experiments when `analytics` is on too             | Your app reads them; experiments count events          |
| `feedback`    | Feedback, and Surveys when `analytics` is on too              | Messages and answers that people send from your app    |
| `revenue`     | Revenue                                                       | The [RevenueCat webhook](integrations.md), without SDK |

**Overview**, **Alerts**, **SDK health**, **Privacy** and **Settings** always show, with only what the app uses:

- **Overview** has the figures of its modules. With `errors` alone those are the open issues, the errors per day and the most common issues.
- **Crash-free rates** need sessions. They come with `analytics`, so an app with only `errors` has none unless it [sends sessions too](#install-only-what-you-use).
- **Alerts** offers rules about its modules, and [digests](digests.md) carry only their numbers. A rule you already have keeps working if you hide its module.
- **The portfolio** leaves out of its totals and incidents what each app hides.

## Choose the modules of an app

Choose them when you create the app, or later under **Settings → Modules**. Changing them needs the `manage` permission. Apps created before modules existed use all of them.

The installation code in **Settings → Install** follows the choice, so it only sets up what the app uses.

The API takes the same list. `modules` is optional when you create an app:

```sh
curl -X PATCH -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  -d '{ "modules": ["errors"] }' "https://pulso.example.invalid/api/apps/$APP_ID"
```

`GET /api/apps/:appId` returns `modules`, and `GET /api/apps/:appId/modules` adds `lastData`, when each module last got data. Flags are read, not sent, so they are not in it.

## Install only what you use

In JavaScript you can also install only the modules an app needs. What you leave out is not in the bundle, does not exist in the client's types and sends nothing.

For errors alone there is a package:

```sh
npm install @vdymirlabs/pulso-errors
```

```ts
import { createErrors } from "@vdymirlabs/pulso-errors";

export const pulso = createErrors({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
});

pulso.captureException(new Error("Hello from Pulso")); // unhandled errors are reported on their own
```

For any other combination, choose the modules of `@vdymirlabs/pulso`:

```ts
import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
  modules: [errors(), flags({ defaults: { "new-paywall": "control" } })],
});
```

The modules are `errors()`, `analytics()`, `performance()`, `flags()` and `feedback()`, and each one takes its own options. They share one queue, one identity and one consent. `createPulso` is the same client with all of them, so existing apps change nothing.

The CLI does either for you: `npx @vdymirlabs/pulso-cli init --only errors` or `--only errors,flags`.

| Client                                       | Size, minified and gzipped |
| -------------------------------------------- | -------------------------- |
| `createErrors`                               | about 10 KB                |
| `createClient` with `errors()` and `flags()` | about 11 KB                |
| `createPulso`, everything in one file        | about 19 KB                |

- **Sessions.** The errors module sends no sessions, so the dashboard shows no crash-free rate. Turn them on with `createErrors({ sessions: true })` or `errors({ sessions: true })`; they follow analytics consent.
- **Performance and surveys need analytics consent**, as with `createPulso`. Surveys also need the `analytics()` module.
- **React.** `PulsoErrorBoundary` comes from `@vdymirlabs/pulso-errors/react` and takes the client in `client`. With `createClient`, use `PulsoProvider` and the hooks of `@vdymirlabs/pulso/react`, but only those of the modules you installed.
- **React Native and Expo.** Pass `storage`, `appState` and `app` yourself, as in **Settings → Install**. `@vdymirlabs/pulso-expo` brings the whole SDK. `nativeCrashes()` from `@vdymirlabs/pulso-native` works in the `integrations` of any client with errors.

The Swift, Kotlin, Flutter and Kotlin Multiplatform SDKs are one package each. Their install code turns off the consent of what the app does not use.

## What turning a module off does

- **It hides, it never deletes.** The data stays, and comes back when you turn the module on again. [Retention](privacy.md) still applies.
- **The server keeps storing what arrives.** Builds of your app that are already installed still send it. Settings tells you when a hidden module got data in the last 7 days. To stop it, turn the module off in your app too.
- **Flags keep working.** Hiding them never changes the values your app reads.
- **Links still open.** A link to a hidden section, such as a person from an error, works as before.
