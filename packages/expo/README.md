# @vdymirlabs/pulso-expo

Automatic screen, session, startup, device and connectivity tracking for [Pulso](https://github.com/Vdymir/pulso) in Expo Router apps. `createExpoPulso` builds a [`@vdymirlabs/pulso`](https://www.npmjs.com/package/@vdymirlabs/pulso) client already wired to AsyncStorage, `AppState`, NetInfo, `expo-application`, `expo-device` and `expo-updates`, and `PulsoProvider` records a screen view for every Expo Router route. Use it in any Expo Router app; for React Native without Expo Router, use the core SDK with the [manual setup](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md#react-native-and-expo). The package also ships an in-app event inspector, `PulsoDebugger`, under the `debugger.js` entry.

## Prerequisites

- An Expo app that uses Expo Router. The package has no native code of its own, so it runs in Expo Go, development builds and release builds.
- These packages in your app, installed with `npx expo install` so their versions match your Expo SDK: `expo-router`, `expo-application`, `expo-device`, `expo-updates`, `@react-native-async-storage/async-storage` and `@react-native-community/netinfo`. `index.js` imports all of them, so they are required peer dependencies, as are `expo`, `react` 18 or later and `react-native`: your package manager warns when one is missing.
- `@vdymirlabs/pulso` as a direct dependency, for the hooks in `@vdymirlabs/pulso/react`. Keep every `@vdymirlabs/pulso*` package on the same version.
- A running Pulso server reachable from the device over HTTPS. See [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally) and [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy).
- An app created in the Pulso dashboard (**New app**) and its public key (`pk_...`) from **Settings**. Clients only ever use the public key. Never put the admin token, an API token (`pat_...`) or the RevenueCat webhook authorization (`rcw_...`) in an app: the SDK refuses them and stays disabled.

## Installation

The quickest path is the Pulso CLI, which detects Expo Router, installs everything below and writes a `pulso.ts` file:

```sh
npx @vdymirlabs/pulso-cli init --test
```

To install by hand:

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-expo   # or: bun add / pnpm add / yarn add
npx expo install expo-application expo-device expo-updates @react-native-async-storage/async-storage @react-native-community/netinfo
```

## Step-by-step setup

1. Create the client once, outside your components, in `pulso.ts`:

   ```ts
   import { createExpoPulso } from "@vdymirlabs/pulso-expo";

   export const pulso = createExpoPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     debug: __DEV__,
   });
   ```

2. Mount exactly one provider in the root layout, `app/_layout.tsx`:

   ```tsx
   import { Stack } from "expo-router";
   import { PulsoProvider } from "@vdymirlabs/pulso-expo";
   import { pulso } from "../pulso";

   export default function Layout() {
     return (
       <PulsoProvider client={pulso}>
         <Stack />
       </PulsoProvider>
     );
   }
   ```

3. Record product events from any screen with the hooks from `@vdymirlabs/pulso/react`:

   ```tsx
   import { Button } from "react-native";
   import { usePulso } from "@vdymirlabs/pulso/react";

   export default function Home() {
     const client = usePulso();
     return <Button title="Start workout" onPress={() => client.track("workout_started", { source: "home" })} />;
   }
   ```

4. Run the app and open **Live** in the dashboard. You should see `app_open`, `first_open` and a screen view for `/`.

## Usage

### `createExpoPulso(options)`

Accepts every [`@vdymirlabs/pulso` option](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md) plus `autoTrack`. Pass `autoTrack: false` to turn all automatic tracking off, or an object to turn individual signals off:

```ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";
import { stalls } from "@vdymirlabs/pulso/performance";
import { AppState } from "react-native";

export const pulso = createExpoPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  autoTrack: { device: false, screens: true, startup: true, network: true, install: true, opens: true },
  excludeScreens: ["/checkout/card"],
  performance: { instrumentFetch: true, sampleRate: 0.2, tracePropagationTargets: ["https://example.invalid"] },
  integrations: [stalls({ appState: AppState, threshold: 500 })],
});
```

| `autoTrack` key | What it records                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `screens`       | A screen view per route template (`/users/[id]`) and `screen.duration` (foreground time)          |
| `startup`       | `app.start` when the provider mounts. Turn it off and call `pulso.markAppReady()` later if needed |
| `opens`         | `app_open` at launch and on every return from the background                                      |
| `install`       | `first_open` once per public key and storage, after analytics consent                             |
| `network`       | `connectivity_changed` from NetInfo. Uploads pause while offline                                  |
| `device`        | Device model and OS version. App version, build number and `expo-updates` IDs are always attached |

Storage defaults to AsyncStorage. Pass `storage: mmkvStorage(mmkv)` from `@vdymirlabs/pulso` for synchronous writes that survive a crash. For native crashes, Android ANRs and iOS hangs, add `nativeCrashes()` from [`@vdymirlabs/pulso-native`](https://www.npmjs.com/package/@vdymirlabs/pulso-native).

### Remote config

Opt-in. Pass `config` to `createExpoPulso` and the client reads the values the dashboard publishes for your app and environment, with typed getters that never throw and fall back to your defaults:

```ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";

export const pulso = createExpoPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  config: {
    configKey: "pck_demo", // the app/environment key from Remote Config, shown once
    defaults: { "checkout-new": false, greeting: "Hello", theme: { dark: true } },
  },
});

pulso.getBoolean("checkout-new"); // boolean, false when unknown
pulso.getString("greeting"); // string, "" when unknown
pulso.getJson<{ dark?: boolean }>("theme", {}); // object or array, undefined when unknown
```

The config key is public, starts with `pck_` and is specific to this app and environment, so development, preview and production never share values. Any other key disables config without network requests. With it, the client keeps events, errors, performance, flags and feedback as before. Without it, the client is the plain one and asks for no config. It caches the snapshot and ETag in storage per endpoint, app and config key — the key itself is never stored or logged — revalidates with `If-None-Match`, refreshes at startup, on foreground and every five minutes (`config.refreshIntervalMs`, zero to never poll), and dedupes concurrent refreshes. Read the values in components with `useConfig` and `useConfigValues` from `@vdymirlabs/pulso/react`.

### Performance and tracing

`app.start` comes from the provider (`startup`). It counts from the start of the process when [`@vdymirlabs/pulso-native`](https://www.npmjs.com/package/@vdymirlabs/pulso-native) is installed, and from the creation of the client otherwise (Expo Go). `performance.instrumentFetch: true` records every `fetch` call as an `http.request` span, except Pulso's own traffic. `performance.tracePropagationTargets` lists the origins that receive a W3C `traceparent` header so your backend can join the trace; it is empty by default, so no request carries trace headers unless you opt in. See [one trace from the app to the backend](https://pulso.vdymirlabs.com/docs/reference/distributed-traces/). To measure a screen until it shows its content, start a `screen.load` span and end it yourself:

```tsx
import { useEffect } from "react";
import { usePulso } from "@vdymirlabs/pulso/react";

export function useCartLoad() {
  const pulso = usePulso();
  useEffect(() => {
    const load = pulso.startScreenLoad("/cart");
    const request = pulso.startRequest("GET", "https://example.invalid/cart", load);
    void fetch("https://example.invalid/cart", { headers: request.headers })
      .then((res) => request.end(res.status))
      .catch(() => request.end(0))
      .finally(() => load.end());
  }, [pulso]);
}
```

Requests measured by `instrumentFetch` each start their own trace. To nest a request under a screen load, as above, measure it with `startRequest` and leave `instrumentFetch` off, or the request is recorded twice. `performance.sampleRate` keeps or drops whole traces, and spans need analytics and performance consent.

### `PulsoProvider`

Pass an existing client with `client`, or let the provider create and close one from `apiKey`, `endpoint` and `options`. It also exposes the client to every `@vdymirlabs/pulso/react` hook. Do not call `pulso.screen()` for routes the provider already tracks.

```tsx
<PulsoProvider apiKey="pk_demo" endpoint="https://pulso.example.invalid" autoTrack={{ device: false }}>
  <Stack />
</PulsoProvider>
```

### `PulsoDebugger`

An in-app panel with the last 50 events, the queue, the session and the current flags, where you can simulate flag values and flush the queue. It renders only when the client was created with `debug: true` and the app runs in development (`__DEV__`). Pass `language="es"` for Spanish.

```tsx
import { PulsoDebugger } from "@vdymirlabs/pulso-expo/debugger.js";
import { pulso } from "../pulso";

export function DebugPanel() {
  return <PulsoDebugger client={pulso} />;
}
```

Clearing its history leaves the delivery queue intact. Simulated flags are local and do not count as experiment exposures.

## Privacy and consent

Analytics, crashes and performance are separate consent switches, and performance also needs analytics. Persist the user's choice yourself and pass it at creation; revoking a category drops its queued events.

```ts
const pulso = createExpoPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  consent: { analytics: false, crashes: false, performance: false },
});
// After the user accepts:
pulso.setConsent({ analytics: true, crashes: true, performance: true });
```

`first_open` waits for analytics consent. Route templates keep IDs out of screen names; use `normalizeScreen` for anything else that identifies a user.

## Documentation

- [Installation and integrations](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#expo-router)
- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)
- [Performance and tracing](https://github.com/Vdymir/pulso/blob/main/docs/performance.md)
- [ANRs, hangs and native stacks](https://github.com/Vdymir/pulso/blob/main/docs/native-diagnostics.md) and [native symbolication](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md)
- [JavaScript source maps](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#native-diagnostics-and-javascript-source-maps)
- [Sessions](https://github.com/Vdymir/pulso/blob/main/docs/sessions.md) and [campaign attribution](https://github.com/Vdymir/pulso/blob/main/docs/attribution.md)
- [Expo Router sample](https://github.com/Vdymir/pulso/tree/main/examples/expo)

## License

MIT
