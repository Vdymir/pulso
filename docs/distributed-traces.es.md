# De la app al backend: una sola traza

[English](distributed-traces.md) · Español · [Rendimiento de tus apps](performance.es.md) · [Trazas de tus backends](backend-traces.es.md) · [Protocolo](../protocol/distributed-traces.md)

Mira juntas una petición de tu app y lo que tu backend hizo con ella. Responde «¿fue el backend u otra cosa?» cuando una petición va lenta o falla.

Funciona con la cabecera [`traceparent`](https://www.w3.org/TR/trace-context/), un estándar del W3C. El SDK de Pulso la añade a las peticiones a tu backend, OpenTelemetry la lee allí y los dos lados acaban con el mismo ID de traza.

Está desactivado hasta que sigas los pasos de abajo. Sin ellos no cambia nada.

## Actívalo

1. **Registra las peticiones** de tu app con los [spans de rendimiento](performance.es.md#registrar-spans). Necesitan el consentimiento de analítica y el de rendimiento.
2. **Envía las trazas de tu backend** a la misma app de Pulso, como explica [Trazas de tus backends](backend-traces.es.md).
3. **Deja entrar la cabecera**, si tu app se ejecuta en un navegador. Mira [CORS](#cors-hazlo-antes-en-las-apps-web). Hazlo antes del último paso.
4. **Elige cuánto guarda el backend.** Mira [Muestreo](#muestreo-revísalo-antes-de-publicar).
5. **Indica los orígenes** de tu backend en la app:

```ts
// JavaScript, React Native y Expo
createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  performance: { instrumentFetch: true, tracePropagationTargets: ["https://api.example.invalid"] },
});
```

```swift
// Swift
await pulso.setTracePropagationTargets(["https://api.example.invalid"])
```

```kotlin
// Android (Kotlin) y Kotlin Multiplatform
pulso.setTracePropagationTargets(listOf("https://api.example.invalid"))
```

```dart
// Flutter
pulso.setTracePropagationTargets(['https://api.example.invalid']);
```

Después añade las cabeceras de `startRequest` a cada petición, como en los [ejemplos](performance.es.md#registrar-spans). `instrumentFetch` en JavaScript y `PulsoHttpClient` en Flutter lo hacen por ti.

Pon solo orígenes tuyos. La cabecera lleva números al azar y no dice nada de la persona, pero quien la recibe podría relacionar entre sí las peticiones de una traza.

### Qué peticiones la llevan

El origen debe ser el mismo: esquema, host y puerto. Todos los SDK pasan la [misma lista de casos](../protocol/fixtures/trace-propagation.json):

| Con `https://api.example.invalid` en la lista          | Cabecera |
| ------------------------------------------------------ | -------- |
| `https://api.example.invalid/orders?id=1`              | Sí       |
| `https://API.example.invalid:443/`                     | Sí       |
| `http://api.example.invalid/`, otro esquema            | No       |
| `https://api.example.invalid:8443/`, otro puerto       | No       |
| `https://eu.api.example.invalid/`, un subdominio       | No       |
| `https://api.example.invalid./`, con un punto al final | No       |
| `https://api.example.invalid@evil.invalid/`            | No       |
| `/orders`, relativa, fuera de una página web           | No       |

- Si el dominio tiene letras como `ü`, escribe su forma `xn--` en la lista y en la petición. Solo JavaScript y Swift la convierten.
- Si tu app ya puso su propio `traceparent`, `instrumentFetch` y `PulsoHttpClient` lo respetan. Con `startRequest` decides tú qué cabeceras añadir.
- Sin consentimiento de analítica o de rendimiento, o con el cliente cerrado, ninguna petición la lleva. Retirar el consentimiento la detiene al momento.
- `span.traceparent` es solo texto. Si lo copias a mano en una petición, Pulso no puede comprobar el origen ni el consentimiento.

### Redirecciones

El SDK decide antes de que salga la petición. Si tu backend redirige después a **otro origen**, el cliente HTTP puede llevar allí la cabecera, aunque no esté en la lista. Lo hemos visto con `fetch` en Node.js y Bun, `HttpURLConnection`, `URLSession` y el cliente de Dart. En ese caso quitan `Authorization`, pero no `traceparent`. Un navegador pregunta antes al nuevo origen con CORS.

Lo que se escapa es un número al azar, no una identidad. Si aun así quieres evitarlo, no redirijas tu API a servidores ajenos, o no sigas redirecciones en esas peticiones:

| Cliente        | Ajuste                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `fetch`        | `redirect: "error"`. React Native puede ignorarlo                                               |
| OkHttp         | `followRedirects(false)`                                                                        |
| `URLSession`   | Responde `nil` en `urlSession(_:task:willPerformHTTPRedirection:newRequest:completionHandler:)` |
| `http` de Dart | `request.followRedirects = false`                                                               |

## CORS: hazlo antes, en las apps web

Un navegador pide permiso a tu backend antes de enviar esta cabecera a otro origen. **Si tu backend no la permite, el navegador bloquea la petición de tu app**, no solo la traza. Por eso, cambia primero el backend y después la lista:

```http
Access-Control-Allow-Headers: content-type, authorization, traceparent
```

Añade `traceparent` a las cabeceras que ya permites. Si un proxy o una CDN responde a las peticiones `OPTIONS`, cámbialo allí. La primera petición a cada dirección puede necesitar además un viaje más; con `Access-Control-Max-Age` el navegador recuerda la respuesta.

Las apps de iOS y Android no lo necesitan, y tampoco una página que llama a su propio origen.

## Muestreo: revísalo antes de publicar

La cabecera dice si la app guarda la traza (`01`) o no (`00`). OpenTelemetry le hace caso por defecto, y eso tiene una consecuencia: **con un sampler que empieza por `parentbased_`, la app decide lo que guarda tu backend**. Con `parentbased_traceidratio` y `0.1` quizá esperes un 10 %, pero se guardan todas las peticiones con `01`: el 100 % de las de tu app.

| Lo que envía la app                                                       | Por defecto en OpenTelemetry | `parentbased_traceidratio` al 10 % | `traceidratio` al 10 % |
| ------------------------------------------------------------------------- | ---------------------------- | ---------------------------------- | ---------------------- |
| `01`: la app guarda la traza                                              | Todas                        | **Todas**                          | 10 %                   |
| `00`: la descartó `sampleRate` del SDK de JavaScript                      | Ninguna                      | Ninguna                            | 10 %                   |
| Sin cabecera: sin consentimiento, origen fuera de la lista u otro cliente | Todas                        | 10 %                               | 10 %                   |

En el backend al que llaman tus apps, el ajuste seguro es el que no mira la cabecera:

```sh
export OTEL_TRACES_SAMPLER=traceidratio
export OTEL_TRACES_SAMPLER_ARG=0.1
```

Los servicios que están **detrás** pueden usar `parentbased_traceidratio`: quien los llama es tu propio backend, y así guardan las mismas trazas. Con poco tráfico, el valor por defecto está bien.

- Solo el SDK de JavaScript tiene `sampleRate`. Los demás envían `01` en todas las peticiones que llevan la cabecera.
- Cualquiera puede enviar esta cabecera a un backend público, también sin tu app, e incluso elegir ID de traza que pasen el muestreo. Limita las peticiones en tu proxy, y los spans en el [Collector](backend-traces.es.md#desde-un-collector), por ejemplo con la política `rate_limiting` de `tail_sampling`. Pulso también tiene [sus límites](backend-traces.es.md#límites).
- Con una muestra, la mayoría de las peticiones de la app no tienen el lado del backend. Es lo esperado.

## Qué ves

Abre una traza desde cualquiera de estos sitios. Todos llevan a la misma vista:

- **Rendimiento**: una traza lenta o reciente.
- Una **incidencia**: **Trazas antes del error**. El [paquete de diagnóstico](issue-diagnostics.es.md) también dice, en cada petición, qué servicio respondió, cuánto tardó y si falló.
- Una **sesión**: sus peticiones enlazan a su traza.
- **Configuración › Servicios › Trazas de tus backends**, y el [impacto de un incidente](incident-impact.es.md).

Cada span dice si es de la app o de un servicio. Bajo cada petición de la app encuentras una de estas respuestas:

| Respuesta                                             | Cuándo                                                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Falló el backend                                      | La app recibió un 5xx y el backend marca un error                                         |
| El backend la recibió y la app se quedó sin respuesta | Se cortó la conexión o la app dejó de esperar. El backend puede haber hecho el trabajo    |
| Falló, y el backend no informa de ningún error        | La app recibió un 5xx. Puede haber respondido un proxy, o el backend no marca sus errores |
| La mayor parte del tiempo fue del backend             | Dos tercios de la petición, o más                                                         |
| La mayor parte del tiempo fue fuera del backend       | Un tercio o menos fue del backend                                                         |
| El tiempo se repartió entre el backend y el resto     | Algo intermedio                                                                           |
| Los tiempos de los dos lados no encajan               | El backend dice que trabajó más tiempo del que duró la petición                           |

«Fuera del backend» **no** es el tiempo de la red. Es todo lo que el backend no midió: la red, pero también los proxies, las colas antes de tu código y el trabajo del propio teléfono.

### Relojes

El reloj de un teléfono puede ir mal por minutos, así que Pulso nunca lo compara con el de tu backend. De cada lado toma solo cuánto duraron las cosas, y coloca el backend **en el centro** de la petición que lo llamó, con la marca **posición estimada**. Entre los spans de un mismo backend, los tiempos son exactos. Si el backend duró más que la petición, los dos empiezan a la vez y se indica.

### Cuando falta un lado

**No se ha recibido nada de un backend** significa solo eso. No dice que la petición no llegara, ni que el backend no hiciera nada. La vista enumera lo que puede haber pasado:

| Motivo                                                | Qué hacer                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------- |
| La petición no llevaba la traza                       | Añade su origen a la lista, y las cabeceras de `startRequest` a la petición |
| El SDK no dice si la llevaba                          | Actualiza el SDK, o indica los orígenes                                     |
| Ningún backend envía sus trazas a esta app            | Crea una credencial en esta app                                             |
| Es más antigua que lo que se conserva de los backends | Los spans de backend duran 7 días por defecto (`PULSO_TRACE_DAYS`)          |
| Puede que aún esté por llegar                         | Espera unos minutos                                                         |
| La app no tuvo respuesta                              | Puede que no saliera del teléfono                                           |
| El backend o un Collector no la guardaron             | Mira el [muestreo](#muestreo-revísalo-antes-de-publicar)                    |
| Lo que respondió no continúa las trazas               | Un proxy, una caché o un servicio sin OpenTelemetry                         |
| Pulso la rechazó                                      | Mira **Recepción de trazas**, en Trazas de tus backends                     |

Al revés, pueden llegar spans de un backend sin una petición de la app: la persona no dio su consentimiento, la app descartó la traza en su muestreo, sus datos caducaron o se borraron, o no fue tu app quien llamó. Se muestran aparte, con el reloj del backend.

## De qué lado fiarte

La clave pública de una app está dentro de la app, así que cualquiera puede enviar spans falsos de la **app**, también con el ID de una traza real. Puede poner una petición falsa junto a spans reales de tu backend. No puede cambiar esos spans, ni sus cifras, ni los motivos de la recepción. Si investigas un abuso, fíate del lado del backend.

## Privacidad

- **Relaciona a las personas con tu backend.** Por sí solo, un span de un backend no tiene persona. Unido a la app, pertenece a una petición de una sesión y, por tanto, a una persona. Dilo en tu política de privacidad y limita quién puede abrir la app en Pulso.
- **Consentimiento.** Sin consentimiento de rendimiento no hay cabecera ni span de la app, así que no hay relación. Al retirarlo también se descarta lo que el teléfono no había enviado aún. Lo que tu backend registra de sus propias peticiones no depende de él: es [decisión tuya](backend-traces.es.md#qué-se-guarda-y-qué-no).
- **Quién lo ve.** Para ir de una traza a una sesión hace falta el mismo permiso que para ver las sesiones.
- **Exportar.** Los [datos de una persona](privacy.es.md#solicitudes-de-acceso-portabilidad-y-supresión) incluyen `backendSpans` y `backendLogs`: los spans que hay bajo sus peticiones y los [registros](backend-logs.es.md#de-quién-son-los-datos) que van con ellos, con una nota sobre lo que falta.
- **Borrar.** Se borran las peticiones de la persona. Los spans del backend se quedan sin ellas y reciben **otro ID de traza**, para que una exportación o un log antiguos no puedan volver a relacionarlos con ella. Los registros de esas trazas pierden la traza y su mensaje. Las cifras del backend no cambian.
- Pulso no llega a las copias que guardes en otros sistemas, como los logs de tu backend o un Collector que exporta a otro sitio.

## Límites

| Qué                                | Límite                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Spans en la vista de una traza     | 1.000 de la app y 1.000 de los backends. Dice cuántos no se muestran                      |
| Spans de backend en la exportación | 5.000, de los 2.000 spans más recientes de la persona. `truncated` dice si había más      |
| Dónde deben estar los dos lados    | En la misma app de Pulso. Dos apps nunca ven las trazas de la otra                        |
| Una petición que se reintenta      | Los intentos bajo un mismo span se cuentan. Cada `startRequest` es una petición aparte    |
| Un ID de traza que se repite       | Cuenta el primer span con cada ID. La vista dice cuántos se repitieron                    |
| Colas                              | Se muestra un backend que continúa la traza en una cola. Uno que solo añade un enlace, no |

## Si no funciona

| Qué ves                                                    | Solución                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| La app web falla con un error de CORS al indicar un origen | Permite `traceparent` en `Access-Control-Allow-Headers`, también en el proxy. Mientras tanto, quita el origen de la lista |
| Ninguna petición lleva la traza                            | Revisa el origen, letra a letra y con su puerto, y el consentimiento de rendimiento                                       |
| Solo funciona en una plataforma                            | Cada app tiene su lista. En los SDK nativos, añade tú `request.headers` a la petición                                     |
| Están los dos lados, pero en dos trazas                    | Un proxy quita la cabecera, u otra herramienta de la app escribe la suya                                                  |
| El backend tiene la traza, pero no bajo la petición        | Un servicio o proxy intermedio la continuó y no envía sus spans a Pulso                                                   |
| El backend guarda muchas más trazas que antes              | Su sampler sigue a la app. Usa [`traceidratio`](#muestreo-revísalo-antes-de-publicar)                                     |

## Con la API y los agentes de IA

`GET /api/apps/:appId/distributed-traces/:traceId` da los dos lados, con el permiso `read`. Mira el [protocolo](../protocol/distributed-traces.md). Los agentes usan `pulso_backend_trace`, una de las [herramientas MCP de servicios](mcp-service-tools.es.md), que nunca les da el ID de la persona.
