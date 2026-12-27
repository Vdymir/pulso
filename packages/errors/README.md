# @vdymirlabs/pulso-errors

Error tracking on its own for [Pulso](https://github.com/Vdymir/pulso), a self-hosted, open-source app analytics platform. It reports unhandled errors, the exceptions your app catches and, in React Native, native crashes, with breadcrumbs. It has no events, flags, performance or feedback, and it is about half the size of the whole SDK. Use it when an app only needs to know what fails, in browsers, React Native, Expo and Node.js. This package re-exports `@vdymirlabs/pulso/errors`.

## Prerequisites

- **Runtime:** a modern browser (ES2022), React Native or Expo (Hermes), or Node.js 18 or later, with a global `fetch`.
- **A running Pulso server.** See [Run locally](https://github.com/Vdymir/pulso#run-locally) and [Deploy](https://github.com/Vdymir/pulso#deploy).
- **An app public key.** In the Pulso dashboard, select **New app**, leave only **Errors** checked and copy its public key (`pk_...`) from **Settings**.

> Clients only ever use the public key. Never put the admin token, an API token or any other secret in app code: the SDK refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and stays disabled.

## Installation

```sh
npx @vdymirlabs/pulso-cli init --only errors --test
```

The CLI installs the package, writes `pulso.ts` and sends a test error. Or install it yourself:

```sh
npm install @vdymirlabs/pulso-errors
```

## Usage

Create one client in its own module and import it when the app starts:

```ts
// pulso.ts
import { createErrors } from "@vdymirlabs/pulso-errors";

export const pulso = createErrors({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
});
```

Unhandled errors are reported on their own. Report the ones you catch, with context:

```ts
try {
  await checkout();
} catch (error) {
  pulso.captureException(error, { tags: { area: "checkout" } });
}

pulso.addBreadcrumb({ category: "cart", message: "Cart opened", data: { items: 3 } }); // what happened before the next error
await pulso.identify("user_123"); // an opaque internal ID, never an email
```

### React

```tsx
import { PulsoErrorBoundary } from "@vdymirlabs/pulso-errors/react";
import { pulso } from "./pulso";

export const Root = () => (
  <PulsoErrorBoundary client={pulso} fallback={<p>Something went wrong</p>}>
    <App />
  </PulsoErrorBoundary>
);
```

### React Native and Expo

Pass a storage, so that reports survive a restart, and `AppState`. `nativeCrashes()` adds crashes, ANRs and hangs from the operating system. It needs [`@vdymirlabs/pulso-native`](https://www.npmjs.com/package/@vdymirlabs/pulso-native) and a new build.

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createErrors } from "@vdymirlabs/pulso-errors";
import { nativeCrashes } from "@vdymirlabs/pulso-native";
import { AppState, Platform } from "react-native";

export const pulso = createErrors({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  storage: AsyncStorage,
  appState: AppState,
  app: { version: "1.4.0", buildNumber: "42", platform: Platform.OS },
  integrations: [nativeCrashes()],
});
```

## Options

Besides the shared options (`app`, `storage`, `consent`, `redact`, `beforeSend` and the rest of the [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)):

| Option               | Default | What it does                                                                              |
| -------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `captureUnhandled`   | `true`  | Report errors nobody caught.                                                              |
| `sessions`           | `false` | Also send when sessions start and end, for crash-free rates. They need analytics consent. |
| `errorSampleRate`    | `1`     | Share of errors to send, from 0 to 1. Fatal errors are always sent.                       |
| `maxErrorsPerMinute` | `30`    | Most nonfatal errors sent per minute.                                                     |
| `ignoreErrors`       | None    | Messages, or regular expressions, to leave out.                                           |
| `maxBreadcrumbs`     | `30`    | Breadcrumbs kept for the next report.                                                     |

## Add more later

The client is a `createClient` with one module. When the app needs flags or events, install `@vdymirlabs/pulso` and list them:

```ts
import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  modules: [errors(), flags()],
});
```

See [Modules](https://github.com/Vdymir/pulso/blob/main/docs/modules.md) for what each one brings to the dashboard.

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/errors/LICENSE)
