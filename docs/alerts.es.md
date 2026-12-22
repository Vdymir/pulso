# Alertas salientes

[English](alerts.md) · Español · [Privacidad](privacy.es.md) · [Política de seguridad](../SECURITY.es.md)

Pulso puede avisar a un webhook, a un canal de Slack, Microsoft Teams o Discord o a una dirección de email cuando algo va mal en una app, o cuando cambian su uso o sus ingresos. También puede enviar [resúmenes programados](#resúmenes-programados).

| Regla                | Se dispara cuando                                                                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nueva incidencia     | Llega un error o crash con una huella que Pulso no había visto antes en esa app                                                                                  |
| Regresión            | Llega una nueva aparición de una incidencia marcada como resuelta                                                                                                |
| Sesiones sin crashes | El porcentaje de sesiones sin crash en una ventana de tiempo baja de un umbral, y otra vez cuando se recupera                                                    |
| Métrica              | Los eventos, sesiones, usuarios activos, errores o ingresos netos cruzan un límite o cambian respecto a la semana anterior, y otra vez al volver a la normalidad |

Los destinos los define quien administra el servidor. Quien gestiona una app elige a qué destinos avisa cada regla en la sección **Alertas** de la app. El panel y la API solo muestran el ID, el nombre y el tipo de cada destino, nunca su URL, su clave de API ni sus destinatarios.

## Configurar destinos

Define `PULSO_ALERT_DESTINATIONS` con un array JSON, o guarda el mismo JSON en un fichero y pon su ruta en `PULSO_ALERT_DESTINATIONS_FILE`. Usa una de las dos, nunca ambas. El JSON contiene URLs de webhooks y claves de API, así que trátalo como `ADMIN_TOKEN`: guárdalo en un gestor de secretos o en un fichero que solo pueda leer el servidor.

```json
[
  {
    "id": "ops",
    "name": "Webhook de operaciones",
    "type": "webhook",
    "url": "https://hooks.example.invalid/pulso",
    "secret": "una-cadena-aleatoria-de-al-menos-16-caracteres"
  },
  {
    "id": "slack-alertas",
    "name": "Slack #alertas",
    "type": "slack",
    "url": "https://hooks.slack.com/services/T000/B000/XXXX",
    "locale": "es"
  },
  {
    "id": "teams",
    "name": "Alertas en Teams",
    "type": "teams",
    "url": "https://defaultXXXX.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/XXXX/triggers/manual/paths/invoke?api-version=1&sp=XXXX&sv=1.0&sig=XXXX",
    "locale": "es"
  },
  {
    "id": "discord",
    "name": "Discord #incidencias",
    "type": "discord",
    "url": "https://discord.com/api/webhooks/123/XXXX",
    "locale": "es"
  },
  {
    "id": "guardia",
    "name": "Email de guardia",
    "type": "email",
    "endpoint": "https://api.resend.com/emails",
    "apiKey": "re_XXXX",
    "from": "Pulso <alertas@example.invalid>",
    "to": ["guardia@example.invalid"],
    "locale": "es"
  }
]
```

| Campo      | Tipos   | Notas                                                                                                                                                           |
| ---------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`       | Todos   | De 1 a 40 minúsculas, números, `_` o `-`. Las reglas lo usan, así que no lo cambies                                                                             |
| `name`     | Todos   | Se muestra en el panel                                                                                                                                          |
| `type`     | Todos   | `webhook`, `slack`, `teams`, `discord` o `email`                                                                                                                |
| `locale`   | Todos   | `en` (por defecto) o `es`: idioma del texto de la notificación                                                                                                  |
| `url`      | Webhook | Cualquier URL `https://`                                                                                                                                        |
| `secret`   | Webhook | Opcional, 16 caracteres o más. Firma cada petición (consulta [Verificar webhooks](#verificar-webhooks))                                                         |
| `url`      | Slack   | Un [webhook entrante](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks) en `hooks.slack.com`, o en `hooks.slack-gov.com` para GovSlack |
| `url`      | Teams   | La URL de un webhook de Workflows en `api.powerplatform.com` (consulta [Microsoft Teams](#microsoft-teams))                                                     |
| `url`      | Discord | Un webhook de canal en `discord.com/api/webhooks/…`                                                                                                             |
| `endpoint` | Email   | URL `https://` de una API de email por HTTP que acepte `{ from, to, subject, text }` con una clave bearer, como `/emails` de Resend                             |
| `apiKey`   | Email   | Se envía como `Authorization: Bearer …`                                                                                                                         |
| `from`     | Email   | Remitente que acepte la API de email                                                                                                                            |
| `to`       | Email   | De 1 a 20 destinatarios                                                                                                                                         |

Pulso revisa la configuración al arrancar y no se inicia si no es válida. El error indica la entrada y el campo, nunca su valor. Todas las URLs deben usar HTTPS; las de Slack, Teams y Discord deben estar en sus dominios oficiales.

Con Docker Compose, pasa la variable en `docker-compose.yml` (ya está incluida) o monta un fichero:

```sh
PULSO_ALERT_DESTINATIONS="$(cat alert-destinations.json)" docker compose up -d
```

Reinicia el servidor después de cambiar los destinos. Si quitas un destino, sus notificaciones pendientes fallan con `destination not configured`; las reglas conservan el ID hasta que alguien las edite.

### Microsoft Teams

Pulso publica en un canal a través de un webhook de la app Workflows (Flujos de trabajo):

1. En Teams, abre **Más opciones (…)** junto al canal y elige **Flujos de trabajo**.
2. Elige una plantilla de webhook, como **Send webhook alerts to a channel**, y guárdala. Si pregunta quién puede activar el flujo, elige **cualquiera** (_Anyone_): Pulso no tiene una cuenta de Microsoft con la que identificarse.
3. Copia la URL del webhook entera, con todo lo que va después de `?`. Su `sig` permite publicar en el canal a quien la tenga, así que mantenla en secreto.

Después, envía una notificación de prueba desde el panel y búscala en el canal. Teams acepta la petición antes de publicar el mensaje, así que **Entregada** en Pulso significa que el flujo la recibió. Si no aparece nada, revisa el historial de ejecuciones del flujo en Power Automate.

- Teams muestra los mensajes como enviados por Workflows, no por Pulso.
- El flujo pertenece a quien lo creó. Añade otro propietario para que las alertas no se corten cuando esa persona se vaya.
- Los webhooks de `webhook.office.com` no funcionan: Microsoft los retiró [en mayo de 2026](https://learn.microsoft.com/es-es/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook). Pulso tampoco acepta las URLs antiguas de flujos en `logic.azure.com`. Copia la URL actual desde el flujo.

## Crear reglas

Abre una app y ve a **Configuración › Alertas**. Quien tiene el permiso **manage** (propietario, administradores y tokens de API con el permiso `manage`) puede:

- crear, editar, pausar y borrar reglas;
- enviar una notificación de prueba a un destino (5 por destino cada 10 minutos).

Quien puede leer la app ve sus reglas, su estado y las últimas 50 notificaciones con su estado, intentos y último error.

| Ajuste            | Reglas                      | Por defecto | Rango                                                                         |
| ----------------- | --------------------------- | ----------- | ----------------------------------------------------------------------------- |
| Solo crashes      | Nueva incidencia, regresión | No          |                                                                               |
| Umbral            | Sesiones sin crashes        | 99 %        | 50 a 100 %                                                                    |
| Ventana           | Sesiones sin crashes        | 24 h        | 1 a 168 h                                                                     |
| Sesiones mínimas  | Sesiones sin crashes        | 100         | 1 o más                                                                       |
| Métrica           | Métrica                     |             | `events`, `sessions`, `active_users`, `errors`, `revenue`                     |
| Nombre del evento | Métrica (`events`)          | Todos       | 1 a 200 caracteres                                                            |
| Condición         | Métrica                     |             | `above`, `below`, `drops`, `rises`                                            |
| Umbral            | Métrica                     |             | Un valor en `above` y `below`; un porcentaje en `drops` (hasta 100) y `rises` |
| Ventana           | Métrica                     | 24 h        | 1 a 168 h                                                                     |
| Base mínima       | Métrica (`drops`, `rises`)  | 20          | 1 o más                                                                       |

La misma API sirve al panel:

| Ruta                                     | Permiso  | Cuerpo                                    |
| ---------------------------------------- | -------- | ----------------------------------------- |
| `GET /api/alerts/destinations`           | `read`   |                                           |
| `GET /api/apps/:appId/alerts`            | `read`   |                                           |
| `POST /api/apps/:appId/alerts`           | `manage` | `{ name, kind, destinations, enabled, …}` |
| `PUT /api/apps/:appId/alerts/:ruleId`    | `manage` | Igual que `POST`                          |
| `DELETE /api/apps/:appId/alerts/:ruleId` | `manage` |                                           |
| `POST /api/apps/:appId/alerts/test`      | `manage` | `{ destination }`                         |

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/alerts \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Sin crashes 99,5 %","kind":"crash_free","destinations":["slack-alertas"],"threshold":99.5,"windowHours":24,"minSessions":200}'
```

`GET /api/apps/:appId/alerts` devuelve también las últimas 50 notificaciones en `deliveries`. Su `summary` está en inglés; añade `?locale=es` para leerlo en español, sea cual sea el idioma de cada destino.

`kind` es `new_issue` o `regression` (con `fatalOnly` opcional), `crash_free` (con `threshold`, `windowHours` y `minSessions`), o `metric` (con `metric`, `condition`, `threshold` y, opcionalmente, `eventName`, `windowHours` y `minBaseline`).

## Reglas de métrica

Una regla de métrica lee un número de las últimas `windowHours` horas:

| `metric`       | Valor                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `events`       | Eventos registrados y vistas de pantalla. Con `eventName`, solo los eventos registrados con ese nombre |
| `sessions`     | Sesiones iniciadas en la ventana                                                                       |
| `active_users` | Usuarios distintos con una sesión iniciada en la ventana                                               |
| `errors`       | Informes de errores y crashes                                                                          |
| `revenue`      | Ingresos netos en USD de RevenueCat: compras menos reembolsos, sin transacciones de sandbox            |

`above` y `below` comparan ese valor con `threshold`. `drops` y `rises` lo comparan con la misma ventana exactamente 7 días antes, lo que anula los patrones por día de la semana y hora, y se disparan cuando el cambio es de al menos `threshold` por ciento. Por ejemplo, esta regla avisa cuando dejan de llegar eventos tras una versión:

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/alerts \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Caída de eventos","kind":"metric","destinations":["slack-alertas"],"metric":"events","condition":"drops","threshold":50,"windowHours":6}'
```

- Una regla de métrica se comprueba cada 5 minutos, y justo después de cambiar lo que vigila.
- `drops` y `rises` no se evalúan mientras la ventana anterior tenga menos de `minBaseline` (20 por defecto, en la unidad de la métrica), porque los porcentajes de números diminutos son ruido.
- `below`, `drops` y `rises` no se evalúan hasta que la app lleve enviando datos todo el tramo que leen: una ventana en `below`, 7 días más una ventana en las otras. En ingresos cuentan los eventos de producción de RevenueCat. Con un [periodo de retención](privacy.es.md) menor que ese tramo, estas reglas no se evalúan.
- Mientras una regla no se puede evaluar conserva su estado. Así, una regla `drops` disparada sigue así si, una semana después, su base es la propia caída; se recupera cuando las dos ventanas se pueden comparar otra vez.
- Las apps que encolan datos sin conexión los entregan tarde, así que las ventanas muy cortas pueden leer de menos durante un rato.

## Resúmenes programados

Un resumen es un informe diario o semanal de las cifras principales de una app, enviado a los mismos destinos, para que el equipo vea cómo va sin abrir el panel. Quien tiene el permiso **manage** los crea en **Configuración › Alertas › Resúmenes**; una app puede tener hasta 10. Todo el que puede leer la app los ve.

| Ajuste       | Notas                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Nombre       | De 1 a 80 caracteres                                                                                      |
| Destinos     | De 1 a 5                                                                                                  |
| Frecuencia   | `daily` (diaria) o `weekly` (semanal)                                                                     |
| Día          | Solo semanal: de 1 (lunes) a 7 (domingo)                                                                  |
| Hora         | De 0 a 23, en el reloj de la zona horaria                                                                 |
| Zona horaria | Un nombre IANA como `Europe/Madrid`. `UTC` por defecto. No se admiten desplazamientos fijos como `+02:00` |
| Activado     | Un resumen en pausa no se envía                                                                           |

### Qué dice un resumen

Cubre el último día completo (diario) o los últimos 7 días completos (semanal) en su zona horaria, e indica las fechas y la zona. Cada cifra se compara con el mismo número de días anteriores:

| Cifra                | Significado                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Usuarios activos     | Usuarios distintos con una sesión iniciada en el periodo, como en el panel                                                 |
| Sesiones             | Sesiones iniciadas en el periodo                                                                                           |
| Sesiones sin crashes | Porcentaje de esas sesiones sin crash. El cambio va en puntos porcentuales                                                 |
| Nuevas incidencias   | Incidencias vistas por primera vez en el periodo, con las 3 que llegaron a más usuarios: tipo, título y número de usuarios |
| Ingresos netos (USD) | Compras menos reembolsos de producción de RevenueCat. Se omite si la app no tiene datos de RevenueCat                      |
| Eventos principales  | Los 5 nombres de evento más registrados (sin las vistas de pantalla)                                                       |

El panel cuenta los días en UTC, así que un resumen en otra zona horaria puede diferir un poco.

Un resumen dice **sin datos** en lugar de mostrar 0 %, y no da un cambio cuando no hay con qué comparar: la app no existía o aún no enviaba datos durante todo el periodo anterior, ese periodo estaba a cero, o una [retención de errores](privacy.es.md) de como mucho ambos periodos ya borró sus incidencias.

### Reglas de programación

- El primer resumen sale en la siguiente hora programada. Crear, editar o reanudar un resumen nunca envía uno pasado.
- Hay un envío por resumen, destino y periodo, también tras reinicios. Pasa por la bandeja de salida descrita abajo, con los mismos reintentos.
- Si el servidor estaba parado a la hora prevista, al volver envía el último resumen perdido si lleva menos de 24 horas de retraso. Si no, lo omite.
- Los días en que cambia la hora, el día dura 23 o 25 horas. Una hora que no existe se adelanta lo que dura el salto, y de una hora que ocurre dos veces cuenta la primera: sigue saliendo exactamente un resumen.
- El servidor calcula como mucho un resumen cada 30 segundos, así que varios a la misma hora salen un poco separados.

**Enviar ahora** pone en cola el resumen actual, marcado como prueba. Comparte el límite de las notificaciones de prueba: 5 por destino cada 10 minutos.

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/digests \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Resumen del lunes","destinations":["slack-alerts"],"frequency":"weekly","weekday":1,"hour":9,"timeZone":"Europe/Madrid"}'
```

| Ruta                                           | Permiso  | Cuerpo                                                                           |
| ---------------------------------------------- | -------- | -------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/alerts`                  | `read`   | La respuesta incluye `digests`, cada uno con `nextRunAt` (null si está en pausa) |
| `POST /api/apps/:appId/digests`                | `manage` | `{ name, destinations, frequency, weekday, hour, timeZone, enabled }`            |
| `PUT /api/apps/:appId/digests/:digestId`       | `manage` | Igual que `POST`                                                                 |
| `DELETE /api/apps/:appId/digests/:digestId`    | `manage` |                                                                                  |
| `POST /api/apps/:appId/digests/:digestId/send` | `manage` |                                                                                  |

Los cambios y «Enviar ahora» quedan en el registro como `digest.create`, `digest.update`, `digest.delete` y `digest.test`. Borrar un resumen elimina también sus notificaciones, pendientes y pasadas.

### Webhooks de resúmenes

Un resumen usa el mismo sobre y la misma firma que las alertas, con `kind` `digest`. `facts` lleva las cifras; `value`, `previous` y `change` son null cuando no se conocen, y `netRevenue` no aparece sin datos de RevenueCat:

```json
{
  "type": "pulso.alert",
  "version": 1,
  "id": "delivery id",
  "kind": "digest",
  "app": { "id": "app id", "name": "Shop" },
  "title": "[Shop] Resumen diario",
  "text": "2026-06-09 (Europe/Madrid)\nCambios respecto al día anterior.\nUsuarios activos: 120 (+20 % desde 100)\n…",
  "facts": {
    "digestId": "…",
    "frequency": "daily",
    "timeZone": "Europe/Madrid",
    "from": "2026-06-09",
    "to": "2026-06-09",
    "test": false,
    "activeUsers": { "value": 120, "previous": 100, "change": 20 },
    "sessions": { "value": 300, "previous": 316, "change": -5.1 },
    "crashFreeSessions": { "value": 99.1, "previous": 98.8, "change": 0.3 },
    "newIssues": { "value": 1, "previous": 0, "change": null },
    "netRevenue": { "value": 42.5, "previous": null, "change": null },
    "topIssues": [{ "type": "TypeError", "title": "Cannot read properties of undefined", "users": 4 }],
    "topEvents": [{ "name": "checkout", "value": 30, "previous": 27, "change": 11.1 }]
  },
  "url": "https://pulso.example.invalid/#/apps/…/overview",
  "at": 1781074800000
}
```

Los resúmenes solo llevan agregados, nunca identificadores de usuario ni nada sobre una persona concreta. Los títulos de incidencias y los nombres de evento se depuran como el texto de las alertas de incidencias y se recortan a 120 y 80 caracteres.

## Envío, deduplicación y reintentos

Pulso guarda cada notificación en una bandeja de salida dentro de la misma transacción de base de datos que los datos que la provocan, y una tarea en segundo plano envía las pendientes cada 30 segundos. Las notificaciones sobreviven a un reinicio.

- **Una notificación por suceso.** Cada nueva incidencia avisa una vez por regla y destino. Una regresión avisa una vez cada vez que la incidencia pasa de resuelta a regresión. Una regla de sesiones sin crashes o de métrica avisa al empezar a dispararse, no en cada comprobación, y como mucho una vez por hora; vuelve a avisar cuando el valor vuelve a la normalidad.
- **Límite de avalancha.** Una regla de nuevas incidencias o regresiones envía como mucho 20 notificaciones por hora. El resto se guarda como `suppressed`, visible en el panel, y no se envía.
- **Reintentos.** Los errores de red, los tiempos agotados (10 s) y las respuestas `408`, `429` y `5xx` se reintentan a los 1 min, 5 min, 30 min, 2 h y 6 h, o más tarde si la respuesta lo pide con una cabecera `Retry-After`, hasta 6 h. Tras un `429`, un tiempo agotado o un error de red, las demás notificaciones de ese destino también esperan, al menos 1 min, sin gastar sus intentos. Las API de email también se reintentan tras un `409`, su respuesta mientras un intento anterior sigue en curso. Las demás respuestas, como un `404` de un webhook borrado, fallan en el momento. Pulso nunca sigue redirecciones.
- **Los fallos quedan registrados.** Una notificación que se da por perdida añade una entrada `alert.failed` al [registro de actividad](../SECURITY.es.md#registro-de-actividad-y-centro-de-seguridad), con el ID del destino y el motivo (`HTTP 404`, `timeout`, `network error`), nunca su URL.
- **Historial.** Las notificaciones enviadas, fallidas u omitidas se borran a los 30 días.

Los cambios de reglas y las pruebas se registran como `alert.create`, `alert.update`, `alert.delete` y `alert.test`.

## Qué contiene una notificación

Las notificaciones describen la app, no a sus usuarios:

- el nombre de la app y un enlace a la incidencia o a la app en el panel (a partir de `PUBLIC_URL`);
- en incidencias: el tipo de error, el mensaje, el origen y la versión. El mensaje y el origen pasan por el mismo filtro que la [limpieza en el servidor](privacy.es.md#limpieza-en-el-servidor), sean cuales sean los ajustes de privacidad de la app, y se recortan a 300 y 200 caracteres;
- en reglas de sesiones sin crashes: el porcentaje, el umbral, el número de sesiones y la ventana;
- en reglas de métrica: la métrica, el nombre del evento, la condición, el umbral, la ventana, el valor y, en `drops` y `rises`, el valor anterior y el cambio.

Nunca incluyen IDs de usuario ni de sesión, trazas, breadcrumbs, datos del dispositivo ni propiedades de eventos. El texto para Slack y Discord se escapa, Slack no convierte en enlace ninguna dirección que contenga, Teams lo muestra sin formato y los mensajes de Discord no pueden mencionar a `@everyone`, a roles ni a usuarios.

## Verificar webhooks

Un webhook genérico recibe un `POST` JSON:

```json
{
  "type": "pulso.alert",
  "version": 1,
  "id": "id del envío",
  "kind": "new_issue",
  "app": { "id": "id de la app", "name": "Tienda" },
  "title": "[Tienda] Nueva incidencia",
  "text": "TypeError: Cannot read properties of undefined\nVersión: 2.3.0",
  "facts": { "issueId": "…", "type": "TypeError", "message": "…", "culprit": "…", "release": "2.3.0", "fatal": 1 },
  "url": "https://pulso.example.invalid/#/apps/…/errors/…",
  "at": 1767225600000
}
```

`kind` es `new_issue`, `regression`, `crash_free`, `crash_free_recovered`, `metric`, `metric_recovered`, `test` o `digest` (ver [Webhooks de resúmenes](#webhooks-de-resúmenes)). Usa la cabecera `x-pulso-delivery` para ignorar un reintento que ya procesaste. Si el destino tiene `secret`, `x-pulso-signature` vale `sha256=` seguido del HMAC-SHA256 en hexadecimal de `${x-pulso-timestamp}.${cuerpo sin modificar}`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const verify = (secret: string, timestamp: string, body: string, header: string) => {
  const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
  const fresh = Math.abs(Date.now() - Number(timestamp)) < 5 * 60_000;
  return fresh && expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
};
```

Los destinos de email reciben la cabecera `idempotency-key` con el ID del envío, para que las APIs que la admiten no manden el mismo email dos veces.
