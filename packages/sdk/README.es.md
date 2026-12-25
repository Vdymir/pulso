# @vdymirlabs/pulso

[English](https://github.com/Vdymir/pulso/blob/main/packages/sdk/README.md) · Español
SDK sin dependencias para Pulso: analítica, sesiones, rendimiento, errores, feature flags,
feedback y encuestas. Funciona en web, React Native/Expo y Node.

```ts
import { createPulso } from "@vdymirlabs/pulso";

const pulso = createPulso({ endpoint: "https://pulso.example.invalid", publicKey: "pk_…" });
pulso.track("signup_completed");
```

Guía completa en [`docs/sdk.es.md`](https://github.com/Vdymir/pulso/blob/main/docs/sdk.es.md).
