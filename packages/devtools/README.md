# @vdymirlabs/pulso-devtools

Development tools for [Pulso](https://github.com/Vdymir/pulso) in React apps. `Debugger` is a small panel that shows what the SDK is doing: the last 50 events, the delivery queue, the session and user, and the current feature flags, which you can override locally to test each variant. `useInspector` gives you the same data to build your own panel. Use it while instrumenting an app to check event names and properties before they reach the dashboard. The package re-exports `@vdymirlabs/pulso/devtools`, so both import paths are equivalent.

## Prerequisites

- React 18 or later. `Debugger` renders HTML elements, so it needs React DOM (web). For React Native and Expo, use `PulsoDebugger` from [`@vdymirlabs/pulso-expo`](https://www.npmjs.com/package/@vdymirlabs/pulso-expo) instead; `useInspector` works on both.
- A Pulso client from `@vdymirlabs/pulso` created with `debug: true`. Without debug mode the client keeps no history and the panel renders nothing. Keep every `@vdymirlabs/pulso*` package on the same version.
- A running Pulso server. See [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally) and [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy).
- An app created in the Pulso dashboard and its public key (`pk_...`) from **Settings**. Clients only ever use the public key. Never put the admin token or an API token in an app.

## Installation

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-devtools
bun add @vdymirlabs/pulso @vdymirlabs/pulso-devtools
pnpm add @vdymirlabs/pulso @vdymirlabs/pulso-devtools
yarn add @vdymirlabs/pulso @vdymirlabs/pulso-devtools
```

## Step-by-step setup

1. Turn on debug mode in development only:

   ```ts
   import { createPulso } from "@vdymirlabs/pulso";

   export const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     debug: import.meta.env.DEV, // Vite; use your bundler's development flag
     defaults: { "new-paywall": "control" },
   });
   ```

2. Mount the panel somewhere visible, for example at the bottom of your root component:

   ```tsx
   import type { ReactNode } from "react";
   import { PulsoProvider } from "@vdymirlabs/pulso/react";
   import { Debugger } from "@vdymirlabs/pulso-devtools";
   import { pulso } from "./pulso";

   export function Root({ children }: { children: ReactNode }) {
     return (
       <PulsoProvider client={pulso}>
         {children}
         <Debugger client={pulso} />
       </PulsoProvider>
     );
   }
   ```

3. Use the app and expand the **Pulso** panel. Each event appears with its full JSON; select **Send now** to flush the queue and confirm the events in **Live** on the dashboard.

## Usage

### `<Debugger client language? />`

| Prop       | Type           | Description                                 |
| ---------- | -------------- | ------------------------------------------- |
| `client`   | Pulso client   | The client to inspect. Needs `debug: true`. |
| `language` | `"en" \| "es"` | Panel language. Defaults to `"en"`.         |

The panel shows online or offline status, queued and sent counts, the user, app version, session and premium status. It offers:

- **Send now**: calls `client.flush()`.
- **Clear history**: empties the 50-event local history. The delivery queue is not touched.
- **Simulate** and **Reset** for each flag: override a flag locally with a JSON value of the same type, then remove the override. Simulated flags never count as experiment exposures.

### `useInspector(client)`

Returns a snapshot that refreshes every 500 ms, or `undefined` when the client is not in debug mode. Build a custom view with it:

```tsx
import { useInspector } from "@vdymirlabs/pulso-devtools";
import { pulso } from "./pulso";

export function QueueBadge() {
  const info = useInspector(pulso);
  if (!info) return null;
  return (
    <span title={info.session}>
      {info.online ? "Online" : "Offline"} · {info.pending} queued · {info.sent} sent
    </span>
  );
}
```

The snapshot has `session`, `user`, `version`, `premium`, `pending`, `sent`, `online` and `events`. In debug mode the client also exposes the optional methods `simulateFlag(key, value?)` and `clearInspector()`, so call them as `pulso.simulateFlag?.("new-paywall", "v2")`.

## Privacy

Debug mode keeps a copy of the last 50 events in memory after redaction and logs SDK activity to the console. Enable it only in development builds and never ship the panel to production users. The inspector does not change what is sent or the consent switches for analytics, crashes and performance.

## Documentation

- [Experiments and debugging](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#experiments-and-debugging)
- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)

## License

MIT
