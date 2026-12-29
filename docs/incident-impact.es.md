# Qué pasó en tu app mientras un servicio estaba caído

[English](incident-impact.md) · Español · [Incidentes](service-incidents.es.md) · [Monitores de servicios](service-monitors.es.md) · [Rendimiento](performance.es.md) · [Protocolo](../protocol/incident-impact.md)

Un [monitor](service-monitors.es.md) dice que tu backend se cayó. No dice si alguien lo notó. Abre un incidente en **Configuración › Servicios** y lee **Qué pasó en la app mientras tanto**: Pulso compara a las personas que usaron la app durante la caída con las mismas horas de los días anteriores.

**Nunca dice que el servicio causara algo.** Dice qué empeoró, qué lo hace dudoso y qué no puede saberse con estos datos.

## Di qué peticiones van al servicio

Pulso solo sabe que una petición va a un servicio cuando algo lo dice. Nunca lo adivina por nombres parecidos.

1. **Registra las peticiones en la app.** En JavaScript, activa `performance: { instrumentFetch: true }`. En las demás plataformas, usa `startRequest`. Consulta [Rendimiento](performance.es.md). Las personas también deben permitir los datos de rendimiento.
2. **Envía el entorno**, como `production`, el mismo que tiene el servicio en Pulso.
3. **No hagas nada más si la app llama al mismo host que el monitor.** Su host se usa desde el principio. Si es otro, o lo comparten varios servicios, elige **Unir con la app** en el servicio y escribe los hosts, con una ruta si hace falta. Pulso muestra los hosts que tu app llamó en los últimos 7 días.
4. **Añade hasta 3 flujos**, como de `checkout_started` a `purchase_completed` en 60 minutos. Muestran si terminaron menos personas de las que empezaron.

Cambiarlo necesita permiso para gestionar la app (`manage`) y queda en el [registro de actividad](audit-log.es.md). También cambia la respuesta de los incidentes pasados, porque no se guarda ninguna.

`api.example.com` con la ruta `/checkout` incluye `/checkout` y `/checkout/:id`, pero no `/checkout-old`. Deja el host vacío para una web que llama a su propio origen, y escribe una ruta.

### Qué se puede unir hoy

| Datos                         | Se unen al servicio por                                                           |
| ----------------------------- | --------------------------------------------------------------------------------- |
| Peticiones de la app          | Su host y su ruta                                                                 |
| Errores y cierres inesperados | Solo por el momento y el entorno                                                  |
| Conversión                    | Solo por el momento, el entorno y los flujos que elegiste                         |
| Plataforma y versión          | Dividen todo lo anterior                                                          |
| Trazas                        | Son ejemplos de peticiones fallidas, vistas desde la app                          |
| Compras                       | Solo por el momento. Llegan tarde y no deciden nada                               |
| País y logs                   | No se unen                                                                        |
| Lo que hizo el backend        | Solo en las peticiones fallidas que [llevaban la traza](distributed-traces.es.md) |

## Qué significa cada nivel

| Nivel                                                      | Qué significa                                                                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **No se sabe**                                             | Faltan datos. **No significa que nadie se viera afectado**                                                                             |
| **Sin subida visible**                                     | Había datos para ver una subida de 5 puntos en peticiones fallidas o errores, y no la hubo. Una menor puede no haberse visto           |
| **Solo coincide en el tiempo**                             | Empeoraron los errores, los cierres o un flujo, y nada los une al servicio                                                             |
| **Visto en sus peticiones**                                | Las peticiones al servicio fallaron más o fueron más lentas, pero otra cosa puede explicarlo                                           |
| **Visto en sus peticiones, y claramente más que en otras** | Lo mismo, y las peticiones a otros sitios no empeoraron tanto, y nada más que se sepa lo explica. Es el más fuerte, y no es una prueba |

Debajo, **Qué lo hace dudoso** enumera las otras explicaciones: ya estaba alto antes, siguió después de la recuperación, empeoraron todas las peticiones, hubo una versión nueva o un incidente externo, u otro servicio tiene las mismas peticiones. Cualquiera de ellas impide el nivel más fuerte.

### Cosas que parecen un impacto y no lo son

- **Los errores suben todos los sábados por la noche, y el servicio se cayó en uno.** Pulso lo compara con los sábados anteriores y no ve nada raro.
- **Las personas tenían mala red.** Fallan las peticiones a todos los sitios, no solo las de tu servicio. La respuesta lo dice.
- **Publicaste una versión a esa hora.** Los errores pueden ser de la versión. Por eso se muestra y el nivel se queda más bajo.
- **Los errores empezaron diez minutos antes de la caída.** Otra cosa pudo romper ambos.
- **No llegó nada de la app.** Parece tranquilo, y puede que nadie pudiera abrirla. El silencio nunca es «sin subida».

## Cómo compara

- **Cuándo.** Desde el primer fallo hasta el primer acierto, sin el tiempo que estuvo activo o que Pulso no miraba. Solo las primeras 24 horas. Si el incidente sigue abierto, hasta el último de estos momentos: 5, 15 y 30 minutos, y 1, 2, 4, 8, 16 y 24 horas. Entre ellos la respuesta no cambia, así que mirar a todas horas no encuentra falsas alarmas.
- **Con qué.** Las mismas horas de hasta 14 días de los últimos 28: primero el mismo día de la semana y luego los más recientes. Quedan fuera los días con otro incidente, mantenimiento, un incidente externo, sin datos o con versiones muy distintas, y la página dice cuántos y por qué.
- **Quién.** Personas, nunca el número de errores: una persona con 500 errores es una persona. Cada una cuenta una vez al día.
- **Con qué seguridad.** Se comparan muchas cosas a la vez, así que los rangos son más anchos de lo normal. Un cambio cuenta desde 2 puntos, con 5 personas o más detrás, 30 personas en la caída y 5 días anteriores. No se muestra ninguna plataforma o versión con menos de 30 personas.

Una petición lenta es la de una persona cuyas peticiones tardaron, de media, más que las del 95 % de las personas en días normales. Una fallida no tuvo respuesta o dio un estado 5xx.

**Cuántas veces se equivoca.** En 2.750 caídas simuladas sin ningún impacto, miradas diez veces cada una, el nivel más fuerte no salió nunca. **Visto en sus peticiones** salió en entre el 0,4 y el 8 % de ellas, y **Solo coincide en el tiempo** en entre el 0 y el 7 %: lo máximo, cuando los días son muy distintos entre sí. Una plataforma o versión se marcó como peor por error en hasta el 10 %, así que no te fíes de una sola. En una caída que hizo fallar a 30 de cada 100 personas, el nivel más fuerte salió en el 97 % con 300 personas, y en el 1 % con 60, donde casi siempre fue **Visto en sus peticiones**. Cuando fallaron 5 de cada 100, con 300 personas, dos de cada tres caídas pasaron sin verse.

## Qué falta

**Qué no se puede decir** enumera lo que falta. Lo más común:

| Mensaje                                            | Qué hacer                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Nada dice qué peticiones van a este servicio       | Elígelas con **Unir con la app**, o añade un monitor                                                  |
| La app no envió ninguna petición a este servicio   | Registra las peticiones y revisa el host. También puede que nadie permitiera los datos de rendimiento |
| Muy pocas personas o muy pocos días                | Nada. Una app pequeña necesita una caída larga para mostrar algo                                      |
| Los días habituales son muy distintos entre sí     | Nada. No se puede descartar una subida de 5 puntos                                                    |
| No llegó nada, o menos de la mitad de las personas | Mira **Sesiones**. Las personas que faltan pueden ser las afectadas                                   |
| Aún pueden llegar datos                            | Vuelve pasadas 24 horas. Quien estaba sin conexión envía sus datos tarde, y cuentan cuando ocurrieron |
| La app no dice su entorno                          | Envíalo. Hasta entonces se usan todos los datos sin entorno                                           |
| Algunos días anteriores no se vigilaban            | Nada. El servicio pudo estar caído en ellos, y entonces la comparación es menos clara                 |
| Solo se mide la primera parte                      | Nada. Hay más de 40.000 filas de un tipo en un día, y se usa la misma parte de cada día               |

Las [trazas de tu backend](backend-traces.es.md) tampoco cambian el nivel: a menudo son una muestra, y un backend caído no envía ninguna. El incidente enlaza a las de ese momento.

Si tus peticiones [llevan la traza](distributed-traces.es.md), **Peticiones fallidas en tus backends** dice cuántas llegaron a un backend. Que no se haya recibido ningún span no prueba que la petición no llegara, así que léelo junto a cuántas llevaban la traza. Mira 2.000 peticiones fallidas como máximo, y no aparece cuando los spans de ese momento ya caducaron.

## Desde una incidencia

Una [incidencia](issue-diagnostics.es.md) muestra **Servicios caídos a la vez** cuando ocurrió durante un incidente de los últimos 30 días, con la parte del tiempo que ocuparon esos incidentes. Si ocuparon el 10 % del tiempo y tienen el 10 % de las veces, eso es lo que da el azar.

Nada de esto cambia el estado de una incidencia ni el veredicto de una [versión](release-recommendations.es.md) o una [corrección](issue-verification.es.md), ni avisa a nadie. Si decides que la caída lo explica, anota un incidente externo.

## Con la API y agentes de IA

| Ruta, bajo `/api/apps/:appId`            | Permiso  | Qué hace                                                               |
| ---------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `GET /service-incidents/:id/impact`      | `read`   | El nivel, lo que hay en contra, lo que falta y todas las cifras        |
| `GET /issues/:issueId/service-incidents` | `read`   | Los incidentes en los que ocurrió una incidencia                       |
| `GET /services/:id/telemetry`            | `read`   | Las peticiones y los flujos de un servicio, y los hosts que usó la app |
| `PUT /services/:id/telemetry`            | `manage` | Los cambia. `revision` es la que leíste, 0 la primera vez              |

```sh
curl -X PUT -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{
    "requests": [{ "host": "api.example.com", "path": "/checkout" }],
    "flows": [{ "from": { "name": "checkout_started" }, "to": { "name": "purchase_completed" }, "withinMinutes": 60 }],
    "revision": 0
  }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services/$SERVICE_ID/telemetry"
```

Los agentes lo leen con `pulso_incident_impact` y `pulso_issue_service_incidents`. Consulta las [herramientas MCP de servicios](mcp-service-tools.es.md).

## Privacidad y límites

- Solo usa datos que las personas permitieron. Cuando [borras a una persona](privacy.es.md) o sus datos caducan, también salen de las respuestas sobre el pasado.
- No muestra ninguna persona, URL ni identificador: los hosts y rutas son los que elegiste, y las trazas son las que ya ves en **Rendimiento**, y solo se abren con permiso para leer la app.
- No se puede medir un incidente más antiguo que los datos de la app. Entonces la respuesta es **No se sabe**.
- No dice nada de quien no pudo abrir la app, o de cuyos datos nunca llegaron.
- Una pregunta lee 15 días de datos, así que se calcula aparte de lo que envían tus apps, y la página solo pregunta cuando la abres o eliges **Volver a calcular**.
