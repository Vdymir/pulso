# SDK de Pulso

[English](sdk.md) · Español
Ver también [instalación local, automatización de Expo, privacidad e integraciones](integraciones.md).

`@vdymirlabs/pulso` no tiene dependencias y funciona en navegador, React Native/Expo y Node. Nunca
bloquea el arranque ni lanza excepciones hacia tu app. Sin `endpoint` o `publicKey`, o con
`enabled: false`, devuelve un cliente desactivado con la misma API (no hace red, y los flags salen
de `defaults`). Usa solo la clave pública de la app (`pk_…`): el SDK rechaza los valores que
empiezan por `sk_`, `pat_`, `rcw_` o `Bearer `, registra `[pulso] disabled:` solo con el prefijo y
sigue desactivado. Consulta [Claves en las apps](../SECURITY.es.md#claves-en-las-apps).

## Web / React

```tsx
import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useTrack, useBugReport } from "@vdymirlabs/pulso/react";

export const pulso = createPulso({
  endpoint: "https://pulso.midominio.com",
  publicKey: "pk_…",
  app: { version: import.meta.env.VITE_APP_VERSION },
  defaults: { "new-paywall": "control" },
  performance: { instrumentFetch: true }, // mide las llamadas fetch de tu app
});

<PulsoProvider client={pulso}>
  <PulsoErrorBoundary fallback={({ reset }) => <button onClick={reset}>Reintentar</button>}>
    <App />
  </PulsoErrorBoundary>
</PulsoProvider>;

function Paywall() {
  useScreen("Paywall");
  const variant = useFlag("new-paywall", "control");
  const track = useTrack();
  return <button onClick={() => track("purchase_tapped", { variant })}>Suscribirme</button>;
}
```

En navegador, Web Vitals (LCP, INP, CLS, FCP, TTFB) se recogen solos. Las sesiones se cierran al
ocultar la pestaña y la cola se envía con `keepalive` al salir.

## React Native / Expo

```tsx
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { AppState, Platform } from "react-native";
import Purchases from "react-native-purchases";
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://pulso.midominio.com",
  publicKey: "pk_…",
  storage: AsyncStorage, // cola offline y caché de flags persistentes
  appState: AppState, // sesiones: segundo plano / primer plano
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    platform: Platform.OS,
    updateId: Updates.updateId,
    runtimeVersion: Updates.runtimeVersion,
    channel: Updates.channel,
  },
  device: { model: Device.modelName, os: Platform.Version },
});

// Al iniciar sesión: mismo id en RevenueCat y en Pulso.
await Purchases.logIn(user.id);
await pulso.identify(user.id, { plan: "free" });

// Pantallas con Expo Router:
const pathname = usePathname();
useEffect(() => pulso.screen(pathname), [pathname]);

// Cuando la primera pantalla útil está lista:
pulso.markAppReady();
```

Los crashes de JS (`ErrorUtils`) y las promesas rechazadas en Hermes se capturan solos. Un crash
fatal intenta persistirse de inmediato. AsyncStorage puede perder la escritura si el proceso termina antes de completarla. Usa un adaptador síncrono como MMKV para reducir ese riesgo.

## Node

```ts
const pulso = createPulso({ endpoint, publicKey, app: { version: pkg.version, platform: "node" } });
pulso.captureException(err, { tags: { job: "sync" } });
await pulso.flush(); // antes de terminar un script o una función serverless
```

Usa `uncaughtExceptionMonitor`, así que no cambia el comportamiento de Node: el proceso sigue
terminando ante un error no capturado.

## API

| Método                                                                              | Qué hace                                                                   |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `track(name, props?)` / `screen(name, props?)`                                      | Evento o vista de pantalla                                                 |
| `setSuperProperties(props)`                                                         | Propiedades que se añaden a todos los eventos                              |
| `trackCampaign(campaign)`, `campaignFromUrl(url)`                                   | Registra de dónde vino una apertura ([atribución](attribution.es.md))      |
| `identify(userId \| null, traits?)`                                                 | Asocia el usuario (lo anónimo previo pasa a ser suyo) y reevalúa los flags |
| `reset()`                                                                           | Cierre de sesión: nuevo id anónimo y nueva sesión                          |
| `linkRevenueCat(appUserId)`                                                         | Une con RevenueCat si su id no coincide con el tuyo                        |
| `getFlag(key, fallback?)` / `isEnabled(key)` / `subscribe(fn)`                      | Feature flags                                                              |
| `captureException(err, { fatal, tags, extra, fingerprint })` / `captureMessage`     | Errores                                                                    |
| `addBreadcrumb({ category, message, data })`                                        | Contexto para el próximo error                                             |
| `startSpan(name).end()` / `measure(name, fn)` / `recordMetric(name, value, unit)`   | Rendimiento                                                                |
| `markAppReady({ startedAt? })`                                                      | Tiempo de arranque (`app.start`)                                           |
| `beginSpan(name, attrs?, parent?)` / `span.child(name)` / `startScreenLoad(screen)` | Spans en una traza W3C. Ver [rendimiento](performance.es.md)               |
| `startRequest(method, url, parent?)`                                                | Mide una petición; añade `headers` y llama a `end(status)`                 |
| `sendFeedback` / `requestFeature` / `reportBug`                                     | Feedback; sin red queda en cola y devuelve `{ queued: true }`              |
| `setAnalytics(bool)` / `setErrorReporting(bool)`                                    | Consentimiento en caliente (al desactivar, se borra lo pendiente)          |
| `flush({ keepalive? })` / `close()`                                                 | Enviar ya / liberar                                                        |

Hooks de React: `PulsoProvider`, `usePulso`, `useFlag`, `useFlags`, `useScreen`, `useTrack`,
`useFeedback`, `useFeatureRequest`, `useBugReport` (`send` nunca rechaza; `state`:
`idle | sending | sent | queued | error`) y `PulsoErrorBoundary`.

### Tipar los flags

```ts
declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}
```

## Privacidad y control de volumen

```ts
createPulso({
  // …
  analytics: userConsented, // false: solo errores
  anonymousId: false, // sin id anónimo persistido
  errorSampleRate: 0.5, // la mitad de los errores no fatales
  maxErrorsPerMinute: 30, // por defecto
  ignoreErrors: [/ResizeObserver loop/], // "Script error." ya se ignora
  performance: { sampleRate: 0.2 },
  beforeSend: (event) => {
    if (event.kind === "track" && event.props?.email) delete event.props.email;
    return event; // o null para descartarlo
  },
});
```

No mandes datos personales en `props`, `traits` ni `device`. El `userId` debe ser un id interno,
no un email.

## Contrato de red

Con la configuración predeterminada todas las peticiones son `POST {endpoint}{ruta}?key=pk_…` con `content-type: text/plain` y cuerpo
JSON. Así son _simple requests_: el navegador no hace preflight CORS.

Con `compression: true` la ingesta puede añadir `&gzip=1` y enviar bytes gzip. Actualiza primero el servidor.

| Ruta           | Cuerpo                                              | Respuesta                                   |
| -------------- | --------------------------------------------------- | ------------------------------------------- |
| `/v1/ingest`   | `{ device?, events: PulsoEvent[] }` (≤ 200, ≤ 1 MB) | `{ accepted, rejected }`                    |
| `/v1/flags`    | `{ context, etag? }`                                | `{ flags, etag }` o `{ notModified: true }` |
| `/v1/feedback` | `{ id, kind, message, … }`                          | `{ id }` o `422 { message }`                |

Los eventos llevan un `id` único: los reintentos no duplican. Un 2xx que no sea JSON (un portal
cautivo, por ejemplo) se trata como fallo de red.
