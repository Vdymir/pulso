# @vdymirlabs/pulso-experiments

A/B experiment exposure tracking for [Pulso](https://github.com/Vdymir/pulso), a self-hosted, open-source app analytics platform. Its `useExperiment(key)` React hook returns the variant of a feature flag and records an `experiment_exposure` event the first time the user actually sees that variant in a session. The **Experiments** tab of the dashboard then compares conversion and revenue per variant, with confidence intervals. Use it with React on the web or in React Native, inside a `PulsoProvider`. This package re-exports [`@vdymirlabs/pulso/experiments`](https://www.npmjs.com/package/@vdymirlabs/pulso).

## Prerequisites

- **React 18 or later**, on the web or in React Native.
- **`@vdymirlabs/pulso` and `@vdymirlabs/pulso-react`** on the same version as this package: the hook reads the client from `PulsoProvider`.
- **A running Pulso server.** Run it locally or deploy it with Docker as described in [Run locally](https://github.com/Vdymir/pulso#run-locally) and [Deploy](https://github.com/Vdymir/pulso#deploy).
- **An app public key.** In the Pulso dashboard, select **New app** and copy its public key (`pk_...`) from **Settings**.

> Clients only ever use the public key. Never put the admin token, an API token or any other secret in app code: the SDK refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and stays disabled.

## Installation

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-react @vdymirlabs/pulso-experiments react
bun add @vdymirlabs/pulso @vdymirlabs/pulso-react @vdymirlabs/pulso-experiments react
pnpm add @vdymirlabs/pulso @vdymirlabs/pulso-react @vdymirlabs/pulso-experiments react
yarn add @vdymirlabs/pulso @vdymirlabs/pulso-react @vdymirlabs/pulso-experiments react
```

## Step-by-step setup

1. **Create the flag.** In the dashboard, open **Flags** and create a string flag, for example `paywall_v2`, with a control value (`control`) and a 50% rollout for the alternative (`v2`). Use a new key for each experiment.

2. **Create the client and provider.** Do not set the experiment key in `defaults`: only values assigned by the server count as exposures.

   ```tsx
   import { createPulso } from "@vdymirlabs/pulso";
   import { PulsoProvider } from "@vdymirlabs/pulso-react";

   const pulso = createPulso({ endpoint: "https://pulso.example.invalid", publicKey: "pk_demo" });

   export function Root() {
     return (
       <PulsoProvider client={pulso}>
         <Paywall />
       </PulsoProvider>
     );
   }
   ```

3. **Call `useExperiment` where the user sees the variant**, not higher up the tree, so exposure means the user really saw it.

   ```tsx
   import { useTrack } from "@vdymirlabs/pulso-react";
   import { useExperiment } from "@vdymirlabs/pulso-experiments";

   function Paywall() {
     const variant = useExperiment("paywall_v2");
     const track = useTrack();
     if (variant === undefined) return null; // still waiting for the assignment
     const price = variant === "v2" ? "$4.99" : "$9.99";
     return <button onClick={() => track("purchase_completed", { variant: String(variant) })}>Subscribe for {price}</button>;
   }
   ```

4. **Track the conversion event** (here `purchase_completed`) wherever it happens.

5. **Read the results.** In **Experiments**, enter the flag key and the conversion event. Set a run start when you reuse a key.

## Usage

### `useExperiment(key)`

```ts
function useExperiment(key: string): FlagValue | undefined; // FlagValue = boolean | string | number
```

- Returns the current flag value, like `useFlag(key)`, and rerenders when it changes. It is `undefined` until flags are loaded from the cache or the server.
- Sends `experiment_exposure` with `{ experiment, variant }` once per session, key and variant, and only when the value was assigned by the server. Local defaults and flags simulated in the debugger are not exposures.
- After `identify()` or `reset()` the flags are fetched again for the new identity, so the variant can change.

### Reading the result over the API

The same analysis is available to scripts with an API token that has the `read` scope, created under **Access**. Never call this from an app:

```sh
curl -H "Authorization: Bearer $PULSO_API_TOKEN" \
  "https://pulso.example.invalid/api/apps/APP_ID/experiments?key=paywall_v2&goal=purchase_completed&windowHours=72"
```

## Privacy and consent

Exposures are regular analytics events: they are sent only while analytics consent is granted. Analytics, crashes and performance are separate switches, set with `consent` in `createPulso` and changed with `setConsent()`. Flag assignment works without analytics consent, so the app can still show a variant. Exposure events contain only the experiment key and variant.

## Documentation

- [Experiments and debugging](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#experiments-and-debugging)
- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)
- [`@vdymirlabs/pulso-react` on npm](https://www.npmjs.com/package/@vdymirlabs/pulso-react)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/experiments/LICENSE)
