# @pulso/sdk

SDK sin dependencias para Pulso: analítica, sesiones, rendimiento, errores, feature flags y
feedback. Funciona en web, React Native/Expo y Node.

```ts
import { createPulso } from "@pulso/sdk";

const pulso = createPulso({ endpoint: "https://pulso.midominio.com", publicKey: "pk_…" });
pulso.track("signup_completed");
```

Guía completa en [`docs/sdk.md`](../../docs/sdk.md).
