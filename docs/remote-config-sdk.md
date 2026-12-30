# Remote Config in your app

English · [Español](remote-config-sdk.es.md)

How an app reads [Remote Config](remote-config.md), with the JavaScript SDK first and the native ones at the end.

Values the dashboard publishes per app and environment, separate from flags. The module is opt-in: add `config()` from `@vdymirlabs/pulso/modules` to the modules of a `createClient` client, or pass `config` to `createExpoPulso`, which keeps everything else. `createPulso` does not include it. Apps without it make no config requests.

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
      defaults: { "checkout-new": false, greeting: "Hello", maxItems: 3, theme: { dark: true } },
    }),
  ],
});

pulso.getBoolean("checkout-new"); // boolean, false when unknown
pulso.getString("greeting"); // string, "" when unknown
pulso.getNumber("maxItems"); // number, 0 when unknown
pulso.getJson<{ sort?: string }>("theme", {}); // object or array, undefined when unknown
pulso.getValue("greeting"); // the value or the default
pulso.getValues(); // every value: defaults overlaid with the server's
const stop = pulso.onConfigChange(() => console.log(pulso.getValues()));
await pulso.refreshConfig(); // ask again now, even after a fresh refresh
```

Getters never throw. A published entry reaches a getter only when its declared type (`boolean`, `string`, `number` or `json`) matches the value and the number is finite; anything else — a mismatched type, a corrupt cache, a missing key — answers the `fallback`, then the default, then the zero value (`false`, `""`, `0`, `undefined`). Type the keys once, from the defaults, and unknown or wrong-kind keys become compile errors:

```ts
declare module "@vdymirlabs/pulso" {
  interface Register {
    config: { "checkout-new": boolean; greeting: string; maxItems: number; theme: { dark: boolean } };
  }
}
```

In React, `useConfig(key, fallback?)` rerenders when the value changes and `useConfigValues()` lists them all, from `@vdymirlabs/pulso/react`.

The config key must start with `pck_` (the per-app, per-environment key created in Remote Config). A missing key, an app public key (`pk_…`) or a secret disables the module: it returns the defaults and makes no requests. The client fetches once at startup, again when the app comes to the foreground or the connection returns, and polls every `refreshIntervalMs` (five minutes by default, zero to never poll). Automatic refreshes wait at least one interval since the last attempt, concurrent ones share a single request, and `refreshConfig()` skips the wait. The snapshot and its ETag are cached in storage under a hash of endpoint, app key and config key — the key itself is never stored or logged — so the next launch answers from the cache before the network and revalidates with `If-None-Match`. A `401` keeps the defaults or last cache and writes nothing for the rejected key.

The Android and Kotlin Multiplatform clients use the same opt-in key and typed getters. Android accepts `configKey`, `configDefaults`, and `configRefreshIntervalMs` in `Pulso`; the KMP host also supplies `configFetch`, an adapter for GET that returns status, body and ETag. Import the getter extensions from `dev.pulso` or `dev.pulso.shared`. Both expose `getBoolean`, `getString`, `getNumber`, `getJson`, `getValue`, `getValues`, `onConfigChange`, and `refreshConfig`. KMP calls the host adapter from `refreshConfig()`, `foreground()` and, once per interval, `flush()`, always on the calling thread and never when the client is created; Android uses its built-in GET transport and refreshes on foreground and its polling interval.

See also [Swift and Android](platforms.md#remote-config), [Flutter](remote-config-flutter.md) and [Kotlin Multiplatform](../sdks/kotlin-multiplatform/README.md#remote-config).
