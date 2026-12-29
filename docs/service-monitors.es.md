# Monitoriza tus servicios de backend

[English](service-monitors.md) · Español · [Alertas](alerts.es.md) · [Contexto de despliegue](deployment-context.es.md) · [Protocolo](../protocol/monitors.md)

Dile a Pulso qué servicios de backend usa tu app en cada entorno y deja que compruebe sus URL. Ves en un solo sitio si cada uno está activo, caído o en estado desconocido, junto a los errores de la app, y su [disponibilidad, latencia y certificado](service-history.es.md) con el tiempo.

Cuando uno se cae, Pulso anota un [incidente y puede avisarte](service-incidents.es.md).

Para ver las peticiones que responde un servicio, envía sus [trazas con OpenTelemetry](backend-traces.es.md). **Trazas**, junto a un servicio, las abre.

**Lo que no puede ver.** Comprueba desde la máquina donde corre Pulso, así que no puede saber si esa máquina, o su red, se cae. Para eso, ejecuta una [sonda](external-probes.es.md) en otra máquina.

Sin monitores, Pulso no envía ninguna petición.

## 1. Añade un servicio

Abre la app y ve a **Configuración › Servicios › Nuevo servicio**. Hace falta permiso para gestionar la app: el propietario, un administrador o un token con el alcance `manage`.

- **Nombre**: el `service.name` que tiene el servicio en OpenTelemetry, como `checkout-api`, para poder relacionar después su telemetría.
- **Entorno**: el mismo valor que tus apps envían en [`environment`](deployment-context.es.md), como `production`.

Si dos apps usan el mismo backend, añádelo en las dos. Cada app tiene sus propios miembros y datos.

## 2. Añade un monitor

Elige **Añadir monitor** en el servicio. Lo mejor es una URL hecha para esto, como `/health`: debe ser barata y fallar cuando falla aquello de lo que depende.

| Campo                      | Por defecto | Valores                                                                                                 |
| -------------------------- | ----------- | ------------------------------------------------------------------------------------------------------- |
| URL                        |             | `http` o `https`, sin usuario, parámetros ni fragmento. Puede leerla cualquiera que vea la app          |
| Método                     | `GET`       | `GET` o `HEAD`                                                                                          |
| Comprobar                  | 60 s        | De 1 minuto a 1 día                                                                                     |
| Tiempo límite              | 10 s        | De 1 a 30 segundos, para todo: DNS, redirecciones y cuerpo                                              |
| Estado esperado            | `200-299`   | Hasta 10 estados o rangos                                                                               |
| Texto que debe contener    | Ninguno     | Hasta 200 caracteres, tal cual, en los primeros 64 KiB de un cuerpo UTF-8 sin comprimir. Solo con `GET` |
| Redirecciones a seguir     | 0           | Hasta 3. Con 0, la respuesta es la propia redirección                                                   |
| Fallos para estar caído    | 3           | Resultados seguidos, de 2 a 10                                                                          |
| Aciertos para estar activo | 2           | Resultados seguidos, de 2 a 10                                                                          |

Con la API:

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "checkout-api", "environment": "production" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services"

curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "Health", "url": "https://api.example.invalid/health", "expectedText": "\"status\":\"ok\"" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services/$SERVICE_ID/monitors"
```

`PUT /api/apps/:appId/monitors/:id` sustituye los ajustes por los que envíes, y los que omitas vuelven a su valor por defecto. Envía `"paused": true` para detener las comprobaciones sin borrar el monitor.

## Lee el estado

| Estado          | Significado                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Activo**      | Fueron bien suficientes comprobaciones seguidas                                                                             |
| **Caído**       | Fallaron suficientes comprobaciones seguidas                                                                                |
| **Desconocido** | Pulso no puede saberlo: nunca se comprobó, espera más resultados, no tiene ninguno reciente o el propio Pulso no pudo mirar |
| **En pausa**    | Nadie lo comprueba                                                                                                          |

**Desconocido no es caído.** Si Pulso no tiene red o no puede consultar el DNS, no culpa a tu servicio. No es perfecto: cuando solo falla una parte de la red, un tiempo agotado se ve igual desde los dos lados.

**Comprobar** lo hace al momento. El resultado cuenta como cualquier otro. Puedes pedirlo cada 15 segundos para un monitor y 10 veces por minuto para una app.

Los agentes de IA pueden leer todo esto con las [herramientas MCP](mcp-service-tools.es.md) `pulso_list_services`, `pulso_monitor_details` y `pulso_monitor_history`. No pueden crear ni cambiar monitores.

## Servicios privados

Por defecto Pulso solo se conecta a direcciones públicas, en los puertos 80, 443, 8080 y 8443. Si no, cualquiera que gestione una app podría usar tu servidor para mirar dentro de tu red.

Para monitorizar un servicio interno, u otro puerto, quien administra el servidor lo añade a `PULSO_MONITOR_ALLOW`, separado por comas, y reinicia Pulso:

```sh
PULSO_MONITOR_ALLOW=api.internal,db-proxy.internal:9000,10.20.0.0/16
```

| Entrada             | Abre                                                           |
| ------------------- | -------------------------------------------------------------- |
| `api.internal`      | Ese nombre exacto, en cualquier dirección y puerto             |
| `api.internal:9000` | Ese nombre, solo en ese puerto                                 |
| `10.20.0.5`         | Esa dirección, con cualquier nombre y puerto                   |
| `10.20.0.0/16`      | Todas las direcciones de la red, con cualquier nombre y puerto |

- Abre lo mínimo. Cualquiera que gestione alguna app de este servidor podrá monitorizarlo, y saber qué estados devuelve y si su cuerpo contiene un texto.
- Las direcciones de enlace local y las que usan las nubes para dar credenciales, como `169.254.169.254`, siguen cerradas escribas lo que escribas.
- Los certificados de una autoridad privada funcionan si el proceso confía en ella: pon su fichero en `NODE_EXTRA_CA_CERTS`.
- No se puede leer ni cambiar desde el panel ni la API.

`PULSO_MONITORS=off` desactiva la monitorización en todo el servidor. Úsalo cuando abras una copia de tu base de datos, como una copia de seguridad restaurada, en otra máquina: si no, la copia también comprobará tus servicios.

## Seguridad

Un monitor es una petición que elige otra persona y envía tu servidor, así que Pulso trata toda URL como hostil:

- Comprueba todas las direcciones que tiene el nombre y se conecta a una que comprobó. Un nombre que cambie entre medias no gana nada.
- Verifica el certificado para el nombre de la URL, y no hay forma de desactivarlo.
- Cada redirección pasa las mismas comprobaciones.
- Limita el tiempo, las cabeceras y el cuerpo, y no descomprime.
- Nunca guarda el cuerpo, las cabeceras, las direcciones ni el texto de un error. Un fallo es uno de una lista corta de motivos.
- Los cambios y las comprobaciones manuales quedan en el [registro de actividad](audit-log.es.md), con el host.

Lo que queda: quien gestiona una app puede saber si un sitio público responde y si un nombre existe en tu DNS interno. Las peticiones llevan `User-Agent: Pulso-Monitor` y nada que diga quién eres, pero salen de la dirección de tu servidor.

## Límites

- **Sin cabeceras propias.** No se puede monitorizar una URL que necesite un token. Tampoco lo pongas en la ruta: la URL es visible.
- 50 servicios y 50 monitores por app. El servidor hace como máximo 300 peticiones por minuto, 20 a la vez y 5 a la vez por app. Si muchos servicios se cuelgan al mismo tiempo, las comprobaciones tardan más en llegar, y el estado lo dice.
- Un proceso de Pulso por base de datos, como en el resto de Pulso. Dos procesos no repetirían una comprobación, pero cada uno tiene sus propios límites.
- Borrar un monitor, un servicio o la app borra sus resultados y su historial. Sus [incidentes](service-incidents.es.md) se quedan hasta que se borra la app. Las [copias de seguridad](https://pulso.vdymirlabs.com/es/docs/deploy/#copias-de-seguridad) lo incluyen todo.
