# SDK de Pulso

[English](sdk.md) · Español
Ver también [instalación local, automatización de Expo, privacidad e integraciones](integrations.es.md).

`@vdymirlabs/pulso` no tiene dependencias y funciona en navegador, React Native/Expo y Node. Nunca
bloquea el arranque ni lanza excepciones hacia tu app. Sin `endpoint` o `publicKey`, o con
`enabled: false`, devuelve un cliente desactivado con la misma API (no hace red, y los flags salen
de `defaults`). Usa solo la clave pública de la app (`pk_…`): el SDK rechaza los valores que
empiezan por `sk_`, `pat_`, `rcw_` o `Bearer `, registra `[pulso] disabled:` solo con el prefijo y
sigue desactivado. Consulta [Claves en las apps](../SECURITY.es.md#claves-en-las-apps).

`createPulso` trae todos los módulos. Para incluir solo algunos, como errores, consulta
[Instala solo lo que usas](modules.es.md#instala-solo-lo-que-usas).

## Web / React

```tsx
import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useTrack, useBugReport } from "@vdymirlabs/pulso/react";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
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
  endpoint: "https://pulso.example.invalid",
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

Añade `deployment` para registrar la [versión lógica, el despliegue y el entorno](deployment-context.es.md) de cada evento. En Expo, no escribas el entorno en el JavaScript de una actualización que promueves entre canales.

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

## Captura automática

**Nombres reservados.** Pulso filtra las propiedades de `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` y `element_clicked` incluso si la captura automática está desactivada. También se aplica a las llamadas manuales a `track`. Solo se conservan los campos documentados. Si usas estos nombres para eventos propios, cámbialos antes de actualizar y ajusta los embudos y disparadores de encuestas que los usan. Las pantallas con el mismo nombre no se ven afectadas.

La captura automática registra pantallas, ciclo de vida de la app y clics sin llamadas manuales. Está desactivada por defecto: sin la opción `autocapture`, el SDK envía exactamente lo mismo que antes. Los equivalentes para Swift, Android, Flutter y Kotlin Multiplatform están en [plataformas](platforms.es.md#captura-automática).

```ts
const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  autocapture: true, // o { screens: true, lifecycle: true, clicks: true }
});
```

`true` activa todos los interruptores que aplican a la plataforma. Un objeto activa solo los que valen `true`.

| Interruptor | Dónde                               | Qué registra                                                                                                                                                                 |
| ----------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screens`   | Navegador                           | Un evento `screen` con el nombre de `location.pathname`, al cargar y cuando `pushState`, `replaceState` o `popstate` cambian la ruta. Si repite el nombre anterior, se omite |
| `lifecycle` | React Native y Expo, con `appState` | `app_installed` y `app_updated` (`version`, `build`, `previousVersion`, `previousBuild`), `app_opened` (`fromBackground`) y `app_backgrounded`. Nunca en la web              |
| `clicks`    | Navegador                           | `element_clicked` en enlaces, botones, `input[type=button\|submit\|reset]`, `[role=button]` y elementos `[data-pulso]`, solo con `tag`, `name`, `id` y `route`               |

**Pantallas.** Los segmentos de la ruta numéricos, UUID, hexadecimales de 16 o más caracteres o que contienen `@` pasan a ser `:id`, así que `/users/42/orders` se registra como `/users/:id/orders`. Después se aplican `excludeScreens` y `normalizeScreen` a ese nombre, igual que con `screen()`. La query y el hash nunca se envían. React Native no tiene pantallas automáticas: sigue llamando a `pulso.screen()` desde el listener de navegación, `useScreen` o la [integración de Expo Router](integrations.es.md#expo-router).

**Ciclo de vida.** `app_opened` lleva `fromBackground: false` en un arranque en frío y `true` cada vez que la app vuelve al primer plano. El SDK sigue haciendo su propia gestión del segundo plano, así que las sesiones y los envíos con `keepalive` funcionan como antes. Una vez por arranque compara `app.version` y `app.buildNumber` con los valores que guardó la última vez:

- Sin valor guardado ni datos previos de Pulso en el dispositivo: `app_installed`.
- Sin valor guardado, pero la app ya usaba Pulso antes de activar la captura automática: nada, para no contar instalaciones falsas al actualizar.
- Un valor distinto: `app_updated`.

Después guarda el valor actual. Sin `app.version` no hay detección de instalación ni de actualización. Con [Expo](integrations.es.md#expo-router), `createExpoPulso` ya pasa `appState`; desactiva sus interruptores `opens` e `install` si usas la captura del ciclo de vida, para no contar las aperturas dos veces.

**Clics.** Añade `data-pulso="checkout"` para nombrar un elemento: el valor se envía como `name`. Un clic dentro de `data-pulso-ignore` nunca se registra:

```html
<button data-pulso="checkout">Pagar</button>
<div data-pulso-ignore><button>Borrar mi cuenta</button></div>
```

**Privacidad.** Los eventos capturados automáticamente son analítica: necesitan el consentimiento de analítica y siguen `eventSampleRates`, `beforeSend` y las sesiones igual que los manuales.

- Las pantallas envían solo la ruta normalizada, nunca la query, el hash ni la URL completa.
- Los eventos de ciclo de vida envían solo las propiedades de la tabla. Los clics envían solo el nombre de la etiqueta en minúsculas, el valor de `data-pulso`, el ID del elemento y el nombre de la pantalla actual.
- Los eventos de ciclo de vida y de clic nunca envían texto, `href`, valores de campos, clases, otros atributos ni superpropiedades.
- Cada valor se recorta y se corta a 100 caracteres, y se descarta si contiene `@` o `://`. El servidor aplica las mismas reglas.

## API

| Método                                                                                 | Qué hace                                                                                            |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `track(name, props?)` / `screen(name, props?)`                                         | Evento o vista de pantalla                                                                          |
| `setSuperProperties(props)`                                                            | Propiedades que se añaden a todos los eventos                                                       |
| `trackCampaign(campaign)`, `campaignFromUrl(url)`                                      | Registra de dónde vino una apertura ([atribución](attribution.es.md))                               |
| `identify(userId \| null, traits?)`                                                    | Asocia el usuario (lo anónimo previo pasa a ser suyo) y reevalúa los flags                          |
| `reset()`                                                                              | Cierre de sesión: nuevo id anónimo y nueva sesión                                                   |
| `linkRevenueCat(appUserId)`                                                            | Une con RevenueCat si su id no coincide con el tuyo                                                 |
| `getFlag(key, fallback?)` / `isEnabled(key)` / `subscribe(fn)`                         | Feature flags                                                                                       |
| `getValue(key)` / `getBoolean(key, fallback?)` / `getString` / `getNumber` / `getJson` | Configuración remota. Requiere el módulo `config()`: `createClient` o `createExpoPulso({ config })` |
| `getValues()` / `onConfigChange(fn)` / `refreshConfig()`                               | Listar los valores, observar cambios o pedir de nuevo al servidor                                   |
| `captureException(err, { fatal, tags, extra, fingerprint })` / `captureMessage`        | Errores                                                                                             |
| `addBreadcrumb({ category, message, data })`                                           | Contexto para el próximo error                                                                      |
| `startSpan(name).end()` / `measure(name, fn)` / `recordMetric(name, value, unit)`      | Rendimiento                                                                                         |
| `markAppReady({ startedAt? })`                                                         | Tiempo de arranque ([`app.start`](performance.es.md#arranque-de-la-app))                            |
| `beginSpan(name, attrs?, parent?)` / `span.child(name)` / `startScreenLoad(screen)`    | Spans en una traza W3C. Ver [rendimiento](performance.es.md)                                        |
| `startRequest(method, url, parent?)`                                                   | Mide una petición; añade `headers` y llama a `end(status)`                                          |
| `sendFeedback` / `requestFeature` / `reportBug`                                        | Feedback; sin red queda en cola y devuelve `{ queued: true }`                                       |
| `surveys()` / `onSurvey(fn)`                                                           | Encuestas que mostrar, o abrir una cuando `track` registra su evento ([encuestas](surveys.es.md))   |
| `surveyShown(id)` / `dismissSurvey(id)` / `completeSurvey(id, answers)`                | Resultado de una encuesta: `"sent"`, `"queued"`, `"dropped"` o `"ignored"`                          |
| `setAnalytics(bool)` / `setErrorReporting(bool)`                                       | Consentimiento en caliente (al desactivar, se borra lo pendiente)                                   |
| `flush({ keepalive? })` / `close()`                                                    | Enviar ya / liberar                                                                                 |

Hooks de React: `PulsoProvider`, `usePulso`, `useFlag`, `useFlags`, `useScreen`, `useTrack`,
`useFeedback`, `useFeatureRequest`, `useBugReport` (`send` nunca rechaza; `state`:
`idle | sending | sent | queued | error`), `useSurvey` (`{ survey, shown, dismiss, complete }`: la encuesta que
abrió `onSurvey`, o null, y de nuevo null tras `dismiss()` o `complete(answers)`) y `PulsoErrorBoundary`.

### Tipar los flags

```ts
declare module "@vdymirlabs/pulso" {
  interface Register {
    flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
  }
}
```

### Configuración remota

Valores que el dashboard publica por app y entorno, al margen de los flags. Añade el módulo `config()` a
`createClient`, o pasa `config` a `createExpoPulso`. Consulta [Remote Config en tu app](remote-config-sdk.es.md).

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

| Ruta           | Cuerpo                                                  | Respuesta                                          |
| -------------- | ------------------------------------------------------- | -------------------------------------------------- |
| `/v1/ingest`   | `{ device?, events: PulsoEvent[] }` (≤ 200, ≤ 1 MB)     | `{ accepted, rejected }`                           |
| `/v1/flags`    | `{ context, etag? }`                                    | `{ flags, etag }` o `{ notModified: true }`        |
| `/v1/feedback` | `{ id, kind, message, … }`                              | `{ id }` o `422 { message }`                       |
| `/v1/config`   | GET con `x-pulso-config-key` y `If-None-Match` en caché | 200 `{ version, values }` (solo habilitadas) o 304 |

`/v1/config` es el único GET: no lleva `?key=` en la query y se autentica con la cabecera de la clave de
config de la app y el entorno, así que el navegador hace preflight CORS y el servidor debe aceptar `OPTIONS`
con esas dos cabeceras. Un 304 mantiene la instantánea en caché; un 200 siempre la reemplaza. Un rollback
publica una `version` nueva y mayor; una menor significa que el servidor se restauró de una copia de seguridad.

Los eventos llevan un `id` único: los reintentos no duplican. Un 2xx que no sea JSON (un portal
cautivo, por ejemplo) se trata como fallo de red.

Cuando `/v1/ingest`, `/v1/feedback` o `/v1/surveys/responses` responden 429 o 503 con un `Retry-After`
en segundos enteros, el SDK no envía nada de esas tres colas hasta que pase ese tiempo (una hora como
máximo), tampoco con `flush()` ni al cerrar la página, y después se reanuda solo. Las flags y la
descarga de encuestas no se ven afectadas. La pausa vive en memoria y cualquier otro valor de la
cabecera, como una fecha, mantiene el backoff habitual. Un `fetch` propio debe devolver las cabeceras
de la respuesta.
