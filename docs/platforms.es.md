# SDK por plataforma y eventos tipados

[English](platforms.md) · Español · [Referencia del SDK](sdk.es.md) · [Encuestas](surveys.es.md)

Todos los clientes usan el [Protocolo v1](../protocol/README.md). Empieza con una app de prueba y una clave pública. Usa HTTPS y claves distintas para cada entorno. Abre Salud del SDK en el panel de la app para revisar el envío por cliente y versión. Los contadores de ingesta describen las peticiones que llegan al servidor. Las colas sin conexión no se ven hasta que el dispositivo se conecta.

| Destino                          | Integración                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| React Native, Expo, web, Node.js | [Guía de JavaScript](integrations.es.md)                                                                                                         |
| Plataformas de Apple             | Añade el paquete Swift https://github.com/Vdymir/pulso, desde la versión 0.9.0, e importa Pulso. Llama a los métodos del actor con `await`.      |
| Android                          | Incluye sdks/kotlin como build compuesto de Gradle. Pasa filesDir para que los datos persistan y cierra el cliente al final de su ciclo de vida. |
| Flutter móvil                    | Añade sdks/flutter como dependencia por ruta. Inicializa el binding antes de Pulso.create y registra navigatorObserver.                          |
| Kotlin Multiplatform             | [Adaptadores del host para JVM e iOS](../sdks/kotlin-multiplatform/README.md)                                                                    |

Los clientes de Kotlin, Flutter y Kotlin Multiplatform se integran desde el código fuente. Consulta los [ejemplos](../examples/README.md) para ver la inicialización y las llamadas del ciclo de vida. Swift, Android, Flutter y Kotlin Multiplatform tienen las mismas funciones que JavaScript: sesiones, identidad, consentimiento granular, filtrado, normalización de rutas, muestreo, flags y experimentos con valores forzados para depurar, un inspector de eventos, breadcrumbs y errores, spans de rendimiento, comentarios sin conexión, encuestas headless, identidad de RevenueCat, cambios de suscripción y envoltorios de compra. Envía los ingresos con el webhook del servidor. El panel visual de depuración de JavaScript solo existe en web y React Native; los demás clientes dan los mismos datos con inspect. Obtén el consentimiento necesario antes de iniciar el seguimiento. Usa reset al cerrar sesión. Evita las propiedades sensibles.

Pasa `deployment` a cualquier cliente para registrar la [versión lógica, el despliegue y el entorno](deployment-context.es.md) de cada evento.

Una app que solo necesita una parte de Pulso, como los errores, pasa [`modules`](modules.es.md#instala-solo-lo-que-usas) al crear el cliente.

### Configuración remota

La configuración remota es opcional y distinta de las flags de experimentos. Pasa la clave `pck_…` de la app y el entorno a `PulsoConfig`; sin esta opción, el cliente no consulta la configuración. Los valores están disponibles con getters tipados del actor y usan valores predeterminados locales:

```swift
let client = try Pulso(
  publicKey: "pk_demo",
  endpoint: URL(string: "https://example.invalid")!,
  config: PulsoConfig(
    configKey: "pck_demo",
    defaults: ["checkout-new": false, "greeting": "Hello", "max-items": 3, "theme": ["dark": true]]
  )
)

let enabled = await client.configBoolean("checkout-new")
let greeting = await client.configString("greeting")
let maxItems = await client.configNumber("max-items")
let theme = await client.configJSON("theme") as? [String: Bool]
await client.refreshConfig()
```

En Android, las opciones son parámetros del cliente. [Flutter](remote-config-flutter.es.md) y [Kotlin Multiplatform](../sdks/kotlin-multiplatform/README.md#remote-config) tienen sus propias guías:

```kotlin
val client = Pulso(
    publicKey = "pk_demo",
    endpoint = "https://example.invalid",
    directory = context.filesDir,
    configKey = "pck_demo",
    configDefaults = mapOf("checkout-new" to false, "greeting" to "Hello"),
)
val enabled = client.getBoolean("checkout-new")
val greeting = client.getString("greeting")
```

## Reintentos y límites de peticiones

Cada cliente guarda en el dispositivo los eventos, los comentarios y los resultados de encuestas hasta que el servidor los acepta. Cuando responde 429 o 503 con un `Retry-After` en segundos enteros, el cliente no envía nada de esas colas hasta que pasa ese tiempo, una hora como máximo. Esto incluye `flush()` y los envíos por tamaño y en segundo plano; `flush()` indica que no se envió todo en los clientes donde devuelve un booleano. El envío se reanuda solo, salvo en Kotlin Multiplatform, donde vuelve a enviar tu siguiente `flush()` programado. Las flags y la consulta de encuestas no se ven afectadas. La pausa está en memoria, así que un reinicio la borra, y un valor ausente o no válido, como una fecha, mantiene los reintentos habituales.

Un transporte propio tiene que pasar la cabecera: en Swift como `userInfo["retryAfter"]` del `URLError`, y en Kotlin y Kotlin Multiplatform como `PulsoHttpException(status, retryAfter)`. JavaScript y Flutter la leen de la respuesta de `fetch` o `http.Client`.

## Informes de fallos

| Cliente              | Excepciones no controladas                                                                  | Informes del sistema operativo                                                             |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Swift                | Las notifica MetricKit                                                                      | `await client.collectNativeCrashes()` lee MetricKit en iOS 14+ y macOS 12+                 |
| Android (Kotlin)     | `client.installCrashHandler()` guarda la traza en disco y la envía en el siguiente arranque | `client.collectNativeCrashes(context)` lee ApplicationExitInfo en Android 11+              |
| Flutter              | `captureUnhandled: true` en `Pulso.create`                                                  | `await client.collectNativeCrashes()` usa el código del plugin incluido para iOS y Android |
| Kotlin Multiplatform | `installCrashHandler()` en JVM e iOS                                                        | `collectNativeCrashes(worker)` en iOS, `collectNativeCrashes(context)` en Android          |

Llámalas una vez al arrancar. Cada informe se reenvía una sola vez, necesita consentimiento de errores y no se atribuye al usuario ni a la sesión actuales. Android también reenvía los ANR con el hilo principal de su traza, y MetricKit también reenvía los bloqueos. En Android, `client.monitorHangs()` (Kotlin) o `monitorMainThreadHangs(worker)` (KMP) notifica un hilo principal bloqueado mientras la app está en uso. Pasa el número de build (`buildNumber`) para que los informes correspondan al build exacto; consulta [ANR, bloqueos y trazas nativas](native-diagnostics.es.md). MetricKit entrega los fallos poco después del siguiente arranque y los bloqueos hasta un día después ([limitaciones](native-diagnostics.es.md#limitaciones)). Las salidas por un fallo de Java en Android no llevan traza; las salidas por un fallo nativo en Android 12+ llevan la señal y los frames del hilo que falló. Con el manejador de fallos de Android activo, las salidas de Java se omiten porque el manejador ya envió la traza. Nada de esto garantiza que se recojan todos los fallos nativos.

## Captura automática

**Nombres reservados.** Pulso filtra las propiedades de `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` y `element_clicked` aunque la captura automática esté desactivada. También se aplica a las llamadas manuales a `track`. Solo se conservan los campos documentados. Si usas estos nombres en eventos propios, cámbialos antes de actualizar y actualiza los embudos y los disparadores de encuestas que los usen. Una pantalla con el mismo nombre no se ve afectada.

La captura automática está desactivada por defecto. Sin ella, los clientes envían exactamente lo que registra tu código. Actívala una vez al arrancar:

| Cliente              | Cómo activarla                                                                          | Pantallas                                                          |
| -------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Swift                | `let stop = await client.enableAutocapture()` (o `[.screens]`, `[.lifecycle]`)          | Controladores de vista de UIKit; en SwiftUI siguen siendo manuales |
| Android (Kotlin)     | `val stop = client.enableAutocapture(application, screens = true, lifecycle = true)`    | Actividades en primer plano                                        |
| Flutter              | `final stop = client.enableAutocapture();`                                              | Ya las registra `navigatorObserver`                                |
| Kotlin Multiplatform | `enableAutocapture(application, worker)` en Android, `enableAutocapture(worker)` en iOS | Actividades en primer plano en Android; manuales en iOS            |

Cada llamada devuelve una función que detiene la captura automática.

**Las pantallas** son eventos `screen` normales con el nombre de la clase, sin su módulo ni sus argumentos genéricos: `CheckoutViewController` en iOS, `CheckoutActivity` en Android. Se aplican `excludeScreens` y la normalización de rutas habitual, y se omite una pantalla con el mismo nombre que la anterior. En iOS se omiten los controladores contenedores (de navegación, pestañas, páginas y vista dividida), `UIHostingController` y las clases ajenas al bundle de la app, así que las apps de SwiftUI siguen llamando a `screen`. Kotlin Multiplatform no captura pantallas en iOS.

**Los eventos del ciclo de vida** son eventos `track` reservados:

| Evento             | Propiedades                                            | Cuándo                                                                         |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `app_installed`    | `version`, `build`                                     | Primer arranque con Pulso, antes del primer `app_opened`                       |
| `app_updated`      | `version`, `build`, `previousVersion`, `previousBuild` | La versión o el build no coincide con lo guardado en el arranque anterior      |
| `app_opened`       | `fromBackground` (booleano)                            | `false` en el arranque en frío, `true` cada vez que vuelve al primer plano     |
| `app_backgrounded` | ninguna                                                | La app pasa a segundo plano; después el cliente también ejecuta `background()` |

Los clientes guardan la versión y el build con el resto de su estado. Si no hay una versión guardada pero el cliente ya tenía estado, como un ID anónimo de una app que usaba Pulso antes de la captura automática, no se envía nada, así que actualizar el SDK nunca parece una instalación. La detección se omite cuando no se conoce la versión: pasa `version` (Android), `appVersion` (Flutter, Kotlin Multiplatform) y `buildNumber`; Swift lee `CFBundleShortVersionString` y `CFBundleVersion`. En Android, el `app_opened` en frío espera a la primera actividad, así que un proceso iniciado para trabajar en segundo plano no abre nada; llama a `enableAutocapture` en `Application.onCreate`. Un cambio de configuración, como un giro de pantalla, no cuenta como paso a segundo plano. Kotlin Multiplatform entrega los callbacks a `worker`, que debe ejecutarlos en el worker del cliente, y solo detecta instalaciones cuando el host restaura el estado con `restored` y `persist`.

Los valores son textos recortados a 100 caracteres, y estos eventos nunca llevan super propiedades ni otras propiedades. Con el ciclo de vida activado ya no tienes que llamar a `background()`. Los eventos capturados automáticamente son analítica: necesitan su consentimiento y siguen el muestreo, `beforeSend`, las sesiones y `close()`, igual que `track` y `screen`.

## Encuestas

Las [encuestas](surveys.es.md) son headless: el SDK consulta las encuestas que puede ver una persona y registra los resultados, y la app muestra las preguntas con su propia interfaz.

| Cliente              | Encuestas disponibles                               | Escuchar disparadores                                                    | Resultados                                                                                                            |
| -------------------- | --------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Swift                | `await client.surveys()`                            | `let token = await client.onSurvey { … }`, `removeSurveyListener(token)` | `await client.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, answers: ["nps": .number(9)])`               |
| Android (Kotlin)     | `client.surveys().get()` (fuera del hilo principal) | `val remove = client.onSurvey { … }`, en el hilo de trabajo del SDK      | `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`, cada una un `Future<Boolean>`        |
| Flutter              | `await client.surveys()`                            | `final remove = client.onSurvey((survey) { … })`                         | `await client.surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, {'nps': 9})`                                 |
| Kotlin Multiplatform | `pulso.surveys()` (bloqueante, en el worker)        | `val remove = pulso.onSurvey { … }`                                      | `surveyShown(id)`, `dismissSurvey(id)`, `completeSurvey(id, mapOf("nps" to 9))`, cada una un `Boolean` como `flush()` |

Las respuestas usan como clave el ID de la pregunta: un número entero para `rating` y `nps`, un texto para `single` y `text`, y una lista de textos para `multiple`. Cada cliente guarda las encuestas en memoria durante 5 minutos y las descarta tras `identify` o `reset`. Una encuesta con disparador se abre mediante los listeners cuando la app registra ese evento, una vez por proceso como máximo. Las encuestas sin disparador solo las devuelve `surveys()`. Los resultados van a una cola persistente que sobrevive a los reinicios. Los errores de red, 408, 429 y 5xx se reintentan con el mismo ID, y cualquier otro 4xx descarta el resultado. Las encuestas completadas y descartadas se recuerdan en el dispositivo y no se vuelven a ofrecer; `reset` las olvida. Sin consentimiento de analítica no se consulta, dispara ni envía nada. Kotlin Multiplatform no tiene planificador propio: un disparador salta justo después de `track` si sus encuestas están al día, y si no, en la siguiente llamada a `flush()` o `surveys()`. Los transportes propios notifican los errores HTTP de la misma forma: Swift con `URLError(.badServerResponse, userInfo: ["status": code])`, y Kotlin y KMP con `PulsoHttpException(code)`. Consulta [Reintentos y límites de peticiones](#reintentos-y-límites-de-peticiones) para pasar también `Retry-After`.

## Compartir un plan de eventos

Edita [events.json](../protocol/events.json). Los nombres de eventos y propiedades deben empezar por una letra minúscula ASCII y contener solo minúsculas, dígitos o guiones bajos, hasta 120 caracteres. Las propiedades son obligatorias y admiten string, number y boolean. Desde la raíz del repositorio, ejecuta:

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
bun test protocol/events.test.mjs
```

El generador avisa por stderr de los nombres reservados que los SDK envían por su cuenta: `campaign_open` (atribución de campañas) y los eventos de captura automática `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` y `element_clicked`. La ingesta solo conserva sus propiedades documentadas con los tipos documentados, así que también avisa de cualquier otra propiedad y de los tipos que no coinciden, y sugiere una corrección. Los avisos nunca cambian los archivos generados. Añade `--strict` para que termine con el código de salida 1, por ejemplo en CI. El catálogo está en [protocol/reserved.mjs](../protocol/reserved.mjs), que también exporta `isReservedEvent(name)`.

Pasa la ruta de un registro y un directorio de salida como argumentos posicionales para usar tu propio plan. La generación reemplaza los cinco archivos de salida. Copia en tu aplicación el [archivo generado](../examples/generated) que corresponda. En Kotlin usa Events.kt para Android o SharedEvents.kt para KMP e importa dev.pulso.events.*. El prefijo p_ evita que los nombres de parámetros choquen con palabras reservadas del lenguaje. Los nombres que se envían no cambian.

| Lenguaje     | Registrar un evento de compra                                                |
| ------------ | ---------------------------------------------------------------------------- |
| TypeScript   | `track_purchase_completed(client, "premium", 9.99)`                          |
| Swift        | `await client.track_purchase_completed(p_product: "premium", p_price: 9.99)` |
| Kotlin / KMP | `client.track_purchase_completed(p_product = "premium", p_price = 9.99)`     |
| Dart         | `client.track_purchase_completed(p_product: 'premium', p_price: 9.99)`       |

El registro genera funciones para cada cliente. La API de ingesta sigue aceptando eventos propios que no estén registrados; [compara el plan con los eventos guardados](tracking-plan.es.md) para encontrar diferencias. CI comprueba los archivos generados y valida las peticiones capturadas de los SDK. Las etiquetas de versión que empiezan por v también producen artefactos descargables de código fuente y npm. La publicación en los registros es un paso aparte.
