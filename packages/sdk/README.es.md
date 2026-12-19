# @vdymirlabs/pulso

[English](README.md) · Español
SDK sin dependencias para Pulso: analítica, sesiones, rendimiento, errores, feature flags y
feedback. Funciona en web, React Native/Expo y Node.

```ts
import { createPulso } from "@vdymirlabs/pulso";

const pulso = createPulso({ endpoint: "https://pulso.midominio.com", publicKey: "pk_…" });
pulso.track("signup_completed");
```

Guía completa en [`docs/sdk.es.md`](../../docs/sdk.es.md).
