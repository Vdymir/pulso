# @vdymirlabs/pulso

English · [Español](README.es.md)

Dependency-free analytics, sessions, performance monitoring, error reporting, feature flags and feedback for web, React Native, Expo and Node.js.

```ts
import { createPulso } from "@vdymirlabs/pulso";

const pulso = createPulso({
  endpoint: "https://pulso.example.com",
  publicKey: "pk_…",
});
pulso.track("signup_completed");
```

[SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md) · [Installation and integrations](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md)
