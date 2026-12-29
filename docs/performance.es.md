# Rendimiento y trazas

[English](performance.md)

Pulso mide el arranque de la app, la carga de pantallas y las peticiones de red como **spans**. Los spans de una misma operación comparten una [traza W3C](https://www.w3.org/TR/trace-context/) y forman un árbol padre-hijo, así la pestaña Rendimiento muestra dónde se fue el tiempo: la carga de una pantalla, las peticiones que esperó y lo que hayas medido dentro.

Los datos de rendimiento necesitan consentimiento de analítica y de rendimiento. Rendimiento es un interruptor propio, así que un usuario puede aceptar la analítica y rechazar el rendimiento, pero nunca se activa sin analítica. Sin ambos no se registra ni se propaga ningún span.

## Qué se registra

| Span           | Lo registra                            | Atributos                                           |
| -------------- | -------------------------------------- | --------------------------------------------------- |
| `app.start`    | `markAppReady()`, una vez por arranque | `type`: `cold`, `source`, `beforeSdkMs`             |
| `screen.load`  | `startScreenLoad(screen)` … `end()`    | `screen`: la ruta, con los IDs cambiados por `[id]` |
| `http.request` | `startRequest(method, url)` … `end(n)` | `method`, `host`, `path` (sin query), `status`      |
| cualquiera     | `beginSpan(name)` o `span.child(name)` | los atributos que pases                             |

Cada span es un evento `perf` con `traceId`, `spanId`, un `parentSpanId` opcional y un `status` `ok` o `error`. Las peticiones con estado 0 (fallo de red) o 5xx son errores. Las URL se reducen a host y ruta: se quitan la query y el fragmento, y los segmentos que parecen identificadores (números, UUID, hexadecimales largos o tokens) pasan a `:id`. El servidor vuelve a quitar las queries, así que tampoco las guardan clientes antiguos. Nunca se registran cabeceras de petición ni de respuesta.

## Arranque de la app

`app.start` es el tiempo que espera una persona después de abrir la app. Termina cuando llamas a `markAppReady()`, así que llámalo cuando se vea la primera pantalla útil. `source` dice desde cuándo cuenta:

| `source`     | Cuenta desde                                              | Cuándo                                                                      |
| ------------ | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `process`    | El inicio del proceso, antes de que corra tu código       | iOS, Android 7.0+ y React Native con `@vdymirlabs/pulso-native`             |
| `sdk_init`   | La creación del cliente, así que falta el arranque nativo | Sin ese paquete (Expo Go), tras una recarga y cuando iOS precalienta la app |
| `navigation` | El inicio de la navegación de la página                   | Navegadores                                                                 |
| `custom`     | El `startedAt` que pasas                                  | JavaScript                                                                  |

Con `process`, `beforeSdkMs` es la parte anterior al cliente: arranque nativo, bibliotecas y el bundle de JavaScript o la VM de Dart. Si es la mayor parte del tiempo, mira ahí antes de optimizar tu primera pantalla.

**Crea el cliente lo antes posible**: en `Application.onCreate` en Android, en la `App` o el app delegate en iOS y en el nivel superior de un módulo en React Native. El SDK mira el arranque en ese momento, y poco después iOS deja de decir si precalentó la app.

Pulso descarta los valores que nadie esperó: los arranques en segundo plano (un push, una tarea, un cambio de ubicación), aunque la persona abra la app después, y los de más de tres minutos. Solo el primer cliente de un proceso cuenta desde su inicio, porque una actualización OTA o un hot restart mantienen el proceso.

`createExpoPulso` lee el arranque si `@vdymirlabs/pulso-native` está instalado. Con `createPulso`, pásalo tú:

```ts
import { createPulso } from "@vdymirlabs/pulso";
import { nativeLaunch } from "@vdymirlabs/pulso-native";

export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  launch: nativeLaunch(),
});
```

Los SDK anteriores a `source` cuentan desde la creación del cliente en todas las plataformas menos la web. Al actualizar, los tiempos de arranque suben aunque la app no sea más lenta.

## Registrar spans

```ts
// JavaScript / React Native
const load = pulso.startScreenLoad("Checkout");
const request = pulso.startRequest("GET", "https://api.example.invalid/cart", load);
const res = await fetch("https://api.example.invalid/cart", { headers: request.headers });
request.end(res.status);
const render = load.child("checkout.render");
render.end();
load.end();
pulso.markAppReady();
```

```swift
// Swift
let cartURL = URL(string: "https://api.example.invalid/cart")!
let load = await pulso.startScreenLoad("Checkout")
let request = await pulso.startRequest("GET", url: cartURL, parent: load)
var urlRequest = URLRequest(url: cartURL)
request.apply(to: &urlRequest)
let (_, response) = try await URLSession.shared.data(for: urlRequest)
await request.end(status: (response as? HTTPURLResponse)?.statusCode ?? 0)
await load.child("checkout.render").end()
await load.end()
await pulso.markAppReady()
```

```kotlin
// Android (Kotlin) and Kotlin Multiplatform
val load = pulso.startScreenLoad("Checkout")
val request = pulso.startRequest("GET", "https://api.example.invalid/cart", load)
val call = Request.Builder().url("https://api.example.invalid/cart") // OkHttp
request.headers.forEach { (name, value) -> call.header(name, value) }
val code = okHttp.newCall(call.build()).execute().use { it.code }
request.end(code)
load.child("checkout.render").end()
load.end()
pulso.markAppReady()
```

```dart
// Flutter
final cart = Uri.parse('https://api.example.invalid/cart');
final load = pulso.startScreenLoad('Checkout');
final request = pulso.startRequest('GET', cart, parent: load);
final res = await http.get(cart, headers: request.headers);
request.end(res.statusCode);
load.child('checkout.render').end();
load.end();
pulso.markAppReady();
```

`end()` registra el span una sola vez y devuelve su duración en milisegundos; las llamadas siguientes devuelven la misma duración. Para una operación fallida pasa `"error"` como estado (`end({}, "error")` en JavaScript, `end(status: "error")` en Swift, `end("error")` en Kotlin, `end(status: 'error')` en Dart). En JavaScript, `startSpan` y `measure` siguen funcionando y ahora también generan spans; `beginSpan` es lo mismo que `startSpan`.

## Medir peticiones automáticamente

- **JavaScript**: `performance: { instrumentFetch: true }` envuelve el `fetch` global y registra cada petición salvo el tráfico del propio Pulso.
- **Flutter**: envuelve tu cliente, `final http = PulsoHttpClient(pulso);`, y úsalo para tus peticiones.
- **Swift, Kotlin, KMP**: llama a `startRequest` alrededor de tu cliente HTTP (por ejemplo un interceptor de OkHttp o una función sobre `URLSession`).

## Propagar el contexto de traza a tu backend

Tu backend puede unirse a la traza si tus peticiones llevan la cabecera `traceparent` (OpenTelemetry y la mayoría de sistemas de trazas la leen). Si además envía sus trazas a Pulso, ves [los dos lados juntos](distributed-traces.es.md). La propagación está **desactivada por defecto** y limitada a los orígenes que indiques:

```ts
createPulso({ /* … */ performance: { tracePropagationTargets: ["https://api.example.invalid"] } });
```

```swift
await pulso.setTracePropagationTargets(["https://api.example.invalid"])
```

```kotlin
pulso.setTracePropagationTargets(listOf("https://api.example.invalid"))
```

```dart
pulso.setTracePropagationTargets(['https://api.example.invalid']);
```

Una petición recibe la cabecera solo si se cumple todo esto:

1. Su origen (esquema, host y puerto) es igual a un origen de la lista. `https://api.example.invalid` no coincide con `http://api.example.invalid`, `https://api.example.invalid:8443` ni `https://eu.api.example.invalid`. En JavaScript también puedes pasar una `RegExp`, que se prueba contra el origen.
2. Hay consentimiento de analítica y de rendimiento y el cliente no está cerrado.
3. La app no puso ya una cabecera `traceparent` en esa petición.

Antes de indicar un origen, lee lo que dice la guía sobre [CORS](distributed-traces.es.md#cors-hazlo-antes-en-las-apps-web), porque un navegador bloquea la petición si tu backend no permite la cabecera, y sobre el [muestreo](distributed-traces.es.md#muestreo-revísalo-antes-de-publicar), porque tu backend puede guardar muchas más trazas. El cliente HTTP también puede llevarse la cabecera en una [redirección](distributed-traces.es.md#redirecciones).

Solo se añade `traceparent`. Pulso nunca añade `tracestate`, baggage, cookies, claves ni identificadores de usuario a tus peticiones. Cada span empieza una traza salvo que le pases un padre; en JavaScript el padre también puede ser un valor `traceparent` (`beginSpan("work", undefined, header)`), por ejemplo para continuar una traza iniciada en un web view.

## Muestreo

En JavaScript, `performance.sampleRate` se aplica por traza: una traza se guarda o se descarta entera, y el flag de `traceparent` se lo indica a tu backend. Los SDK nativos registran todos los spans.

## Panel y API

La pestaña Rendimiento muestra [cada versión frente a la anterior](#comparar-versiones), los percentiles de arranque por tipo, los de `screen.load` por pantalla, las rutas HTTP más lentas y las 50 trazas más recientes o más lentas. Al elegir una traza ves sus spans en cascada: los hijos aparecen sangrados bajo su padre y los fallidos se resaltan.

| Endpoint                                             | Devuelve                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /api/apps/:id/performance?days=`                | Métricas, rutas HTTP, tendencias, `startup` y `screens`                  |
| `GET /api/apps/:id/performance/releases?days=&name=` | Una medida de tiempo por plataforma, versión y update                    |
| `GET /api/apps/:id/traces?days=&sort=`               | Trazas recientes (`sort=slow` para las más lentas), `name=` opcional     |
| `GET /api/apps/:id/traces/:traceId`                  | Todos los spans de una traza con su desplazamiento, o 404                |
| `GET /api/apps/:id/distributed-traces/:traceId`      | La misma traza con los [spans de tus backends](distributed-traces.es.md) |

## Comparar versiones

**Por versión** responde si una versión hizo más lenta la app. Elige cualquier medida en milisegundos; empieza con `app.start`. Cada versión se compara, dentro de su plataforma, con la versión anterior más cercana que tenga 30 usuarios o más.

| Veredicto           | Qué significa                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Más lenta           | El p75 subió un 5 % o más, y la proporción de usuarios lentos creció con un 95 % de confianza                       |
| Más rápida          | Lo mismo, en el sentido contrario                                                                                   |
| Estable             | Ninguna de las dos cosas                                                                                            |
| Datos insuficientes | Una de las versiones tiene menos de 30 usuarios, o la medida no tiene versión                                       |
| No comparable       | Las versiones anteriores miden `app.start` desde otro momento (su atributo `source`), así que las cifras engañarían |
| Referencia          | No hay una versión anterior en el periodo                                                                           |

Un usuario es lento cuando su mediana supera el p75 de la versión anterior. Contar usuarios y no muestras evita que unas pocas personas muy activas decidan el veredicto.

Las apps que usan `expo-updates` también ven los updates OTA de cada versión, comparados en el orden en que aparecieron, porque un update puede cambiar la velocidad sin una versión nueva. Las medidas guardadas antes de que Pulso conservara el ID del update cuentan para la versión, pero no para sus updates.

Una versión nueva llega primero a algunos usuarios, a menudo los que tienen teléfonos más nuevos, así que la comparación muestra qué cambió con una versión, no qué lo causó. Para demostrar una causa, usa un [experimento](experiments.es.md). El informe lee las 200.000 medidas más recientes del periodo, y `sampled` vale `true` cuando había más.

## Limitaciones

- Solo se miden arranques en frío. Los arranques en caliente (volver del segundo plano) aún no se registran.
- La carga de pantalla termina cuando llamas a `end()`; ningún SDK detecta por sí solo cuándo está lista.
- Los SDK nativos no instrumentan `URLSession`, OkHttp ni otros clientes automáticamente; usa `startRequest`.
- En los SDK nativos el padre debe ser un `PulsoSpan`; solo JavaScript acepta una cadena `traceparent` como padre.
- Pulso muestra lo que hizo tu backend solo si este [envía sus trazas](backend-traces.es.md) y tus peticiones [llevan la cabecera](distributed-traces.es.md).
