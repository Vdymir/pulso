# Módulos

[English](modules.md)

Pulso tiene seis módulos. Cada app usa los que necesita, y el dashboard solo muestra sus secciones. Una app que solo quiere seguir errores ve **Resumen**, **Errores**, **Versiones** y su configuración, y nada más.

| Módulo        | Secciones                                                            | De dónde salen sus datos                                     |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| `errors`      | Errores, Versiones                                                   | Fallos y excepciones que informa el SDK                      |
| `analytics`   | Eventos, Embudos, Retención, Atribución, Usuarios, En vivo, Informes | Eventos, pantallas y sesiones que envía el SDK               |
| `performance` | Rendimiento                                                          | Tiempos de arranque, pantallas y peticiones que envía el SDK |
| `flags`       | Flags, y Experimentos si `analytics` también está activo             | Tu app los lee; los experimentos cuentan eventos             |
| `feedback`    | Feedback, y Encuestas si `analytics` también está activo             | Mensajes y respuestas que la gente envía desde tu app        |
| `revenue`     | Ingresos                                                             | El [webhook de RevenueCat](integrations.es.md), sin SDK      |

**Resumen**, **Alertas**, **Servicios**, **Actualizaciones OTA**, **Salud del SDK**, **Privacidad** y **Ajustes** aparecen siempre, solo con lo que usa la app:

- **Resumen** tiene las cifras de sus módulos. Con `errors` a solas son las incidencias abiertas, los errores por día y las incidencias más frecuentes.
- **Las tasas sin fallos** necesitan sesiones. Llegan con `analytics`, así que una app con solo `errors` no las tiene salvo que también [envíe sesiones](#instala-solo-lo-que-usas).
- **Alertas** ofrece reglas sobre sus módulos, y los [resúmenes](digests.es.md) llevan solo sus números. Una regla que ya existe sigue funcionando si ocultas su módulo.
- **El portafolio** deja fuera de sus totales e incidencias lo que oculta cada app.

## Elegir los módulos de una app

Elígelos al crear la app, o después en **Ajustes → Módulos**. Cambiarlos requiere el permiso `manage`. Las apps creadas antes de que existieran los módulos los usan todos.

El código de **Ajustes → Instalación** sigue la elección, así que solo configura lo que usa la app.

La API acepta la misma lista. `modules` es opcional al crear una app:

```sh
curl -X PATCH -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  -d '{ "modules": ["errors"] }' "https://pulso.example.invalid/api/apps/$APP_ID"
```

`GET /api/apps/:appId` devuelve `modules`, y `GET /api/apps/:appId/modules` añade `lastData`, cuándo recibió datos cada módulo por última vez. Los flags se leen, no se envían, así que no aparecen ahí.

## Instala solo lo que usas

Todos los SDK aceptan los módulos de la app, así que una app que solo sigue errores envía solo errores. Los clientes sin la opción los usan todos, como antes.

### JavaScript

Lo que dejas fuera no está en el bundle, no existe en los tipos del cliente y no envía nada.

Para errores a solas hay un paquete:

```sh
npm install @vdymirlabs/pulso-errors
```

```ts
import { createErrors } from "@vdymirlabs/pulso-errors";

export const pulso = createErrors({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
});

pulso.captureException(new Error("Hola desde Pulso")); // los errores no controlados se informan solos
```

Para cualquier otra combinación, elige los módulos de `@vdymirlabs/pulso`:

```ts
import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.4.0" },
  modules: [errors(), flags({ defaults: { "new-paywall": "control" } })],
});
```

Los módulos son `errors()`, `analytics()`, `performance()`, `flags()`, `feedback()` y, opcional, `config()` para valores remotos. Cada uno recibe sus propias opciones. Comparten una cola, una identidad y un consentimiento. `createPulso` es el mismo cliente con todos menos `config()`, así que las apps existentes no cambian nada.

La CLI hace cualquiera de las dos cosas: `npx @vdymirlabs/pulso-cli init --only errors` o `--only errors,flags`.

| Cliente                                   | Tamaño, minificado y con gzip |
| ----------------------------------------- | ----------------------------- |
| `createErrors`                            | unos 10 KB                    |
| `createClient` con `errors()` y `flags()` | unos 11 KB                    |
| `createPulso`, todo en un archivo         | unos 19 KB                    |

- **Sesiones.** El módulo de errores no envía sesiones, así que el dashboard no muestra tasas sin fallos. Actívalas con `createErrors({ sessions: true })` o `errors({ sessions: true })`; siguen el consentimiento de analítica.
- **El rendimiento y las encuestas necesitan el consentimiento de analítica**, igual que con `createPulso`. Las encuestas también necesitan el módulo `analytics()`.
- **React.** `PulsoErrorBoundary` viene de `@vdymirlabs/pulso-errors/react` y recibe el cliente en `client`. Con `createClient`, usa `PulsoProvider` y los hooks de `@vdymirlabs/pulso/react`, pero solo los de los módulos que instalaste.
- **React Native y Expo.** Pasa tú `storage`, `appState` y `app`, como en **Ajustes → Instalación**. `@vdymirlabs/pulso-expo` trae el SDK completo. `nativeCrashes()` de `@vdymirlabs/pulso-native` funciona en las `integrations` de cualquier cliente con errores.

### Swift, Kotlin, Flutter y Kotlin Multiplatform

Estos SDK son un paquete cada uno, con una opción `modules`:

```swift
let pulso = try Pulso(
  publicKey: "pk_demo", endpoint: URL(string: "https://pulso.example.invalid")!, modules: [.errors])
```

```kotlin
// Android. En Kotlin Multiplatform es dev.pulso.shared.PulsoModule.
val pulso = Pulso("pk_demo", "https://pulso.example.invalid", filesDir, modules = setOf(PulsoModule.ERRORS))
```

```dart
final pulso = await Pulso.create(
  publicKey: 'pk_demo',
  endpoint: 'https://pulso.example.invalid',
  captureUnhandled: true,
  modules: {PulsoModule.errors},
);
```

Los módulos son `errors`, `analytics`, `performance`, `flags`, `feedback`, `config` y `sessions`. Los métodos de un módulo que dejas fuera siguen existiendo y no hacen nada.

- **Sesiones.** Añade `sessions` a `errors` para tener tasas sin fallos. `analytics` y `performance` ya las traen.
- **Consentimiento.** La opción nunca lo sustituye: un módulo también necesita lo que aceptó la persona. Los flags y el feedback solo necesitan el consentimiento de analítica en una app con `analytics`, `performance` o `sessions`.
- **Quién tuvo un error.** Sin nada que pida el consentimiento de analítica, los errores controlados llevan el ID de usuario, el ID anónimo y los breadcrumbs solo con el consentimiento de fallos. Los errores fatales y los fallos nativos nunca nombran a una persona en estos SDK.

## Qué hace desactivar un módulo

- **Oculta, nunca borra.** Los datos siguen ahí y vuelven al activar el módulo. La [retención](privacy.es.md) se sigue aplicando.
- **El servidor sigue guardando lo que llega.** Las versiones de tu app que ya están instaladas lo siguen enviando. Ajustes te avisa si un módulo oculto recibió datos en los últimos 7 días. Para que dejen de llegar, desactiva el módulo también en tu app.
- **Los flags siguen funcionando.** Ocultarlos no cambia los valores que lee tu app.
- **Los enlaces siguen abriendo.** Un enlace a una sección oculta, como la persona de un error, funciona igual que antes.
