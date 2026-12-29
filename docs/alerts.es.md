# Alertas salientes

[English](alerts.md) · Español · [Privacidad](privacy.es.md) · [Política de seguridad](../SECURITY.es.md)

Pulso puede avisar por Slack, Microsoft Teams, Discord, Telegram, WhatsApp, email o un webhook cuando algo va mal en una app, o cuando cambian su uso o sus ingresos, y abrir un ticket en GitHub Issues o Jira por cada error nuevo. También puede enviar [resúmenes programados](digests.es.md).

| Regla                 | Se dispara cuando                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nueva incidencia      | Llega un error o crash con una huella que Pulso no había visto antes en esa app                                                                                  |
| Regresión             | Llega una nueva aparición de una incidencia marcada como resuelta                                                                                                |
| Sesiones sin crashes  | El porcentaje de sesiones sin crash en una ventana de tiempo baja de un umbral, y otra vez cuando se recupera                                                    |
| Métrica               | Los eventos, sesiones, usuarios activos, errores o ingresos netos cruzan un límite o cambian respecto a la semana anterior, y otra vez al volver a la normalidad |
| Versión               | Una actualización OTA va peor que la anterior y Pulso [recomienda](release-recommendations.es.md) investigarla, pausarla o considerar volver atrás               |
| Servicios del backend | Un [servicio monitorizado](service-incidents.es.md) se cae, otra vez cuando se recupera, y antes de que caduque su certificado TLS                               |

Los [destinos](alert-destinations.es.md) los define quien administra el servidor. Quien gestiona una app elige a qué destinos avisa cada regla en la sección **Alertas** de la app. El panel y la API solo muestran el ID, el nombre y el tipo de cada destino, nunca su URL, su clave de API ni sus destinatarios.

## Crear reglas

Abre una app y ve a **Configuración › Alertas**. Quien tiene el permiso **manage** (propietario, administradores y tokens de API con el permiso `manage`) puede:

- crear, editar, pausar y borrar reglas;
- enviar una notificación de prueba a un destino (5 por destino cada 10 minutos).

Quien puede leer la app ve sus reglas, su estado y las últimas 50 notificaciones con su estado, intentos y último error.

| Ajuste                      | Reglas                      | Por defecto   | Rango                                                                         |
| --------------------------- | --------------------------- | ------------- | ----------------------------------------------------------------------------- |
| Solo crashes                | Nueva incidencia, regresión | No            |                                                                               |
| Umbral                      | Sesiones sin crashes        | 99 %          | 50 a 100 %                                                                    |
| Ventana                     | Sesiones sin crashes        | 24 h          | 1 a 168 h                                                                     |
| Sesiones mínimas            | Sesiones sin crashes        | 100           | 1 o más                                                                       |
| Métrica                     | Métrica                     |               | `events`, `sessions`, `active_users`, `errors`, `revenue`                     |
| Nombre del evento           | Métrica (`events`)          | Todos         | 1 a 200 caracteres                                                            |
| Condición                   | Métrica                     |               | `above`, `below`, `drops`, `rises`                                            |
| Umbral                      | Métrica                     |               | Un valor en `above` y `below`; un porcentaje en `drops` (hasta 100) y `rises` |
| Ventana                     | Métrica                     | 24 h          | 1 a 168 h                                                                     |
| Base mínima                 | Métrica (`drops`, `rises`)  | 20            | 1 o más                                                                       |
| Recomendación               | Versión                     | `investigate` | `investigate`, `pause`, `consider_rollback`, o algo más urgente               |
| Entorno                     | Servicios del backend       | Todos         | Hasta 80 caracteres                                                           |
| Recordatorios, certificados | Servicios del backend       | Sí            |                                                                               |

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

`kind` es `new_issue` o `regression` (con `fatalOnly` opcional), `crash_free` (con `threshold`, `windowHours` y `minSessions`), `metric` (con `metric`, `condition`, `threshold` y, opcionalmente, `eventName`, `windowHours` y `minBaseline`), `release` (con `minAction` opcional), o `service` (con `environment`, `reminders` y `certificates` opcionales).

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

## Envío, deduplicación y reintentos

Pulso guarda cada notificación en una bandeja de salida dentro de la misma transacción de base de datos que los datos que la provocan, y una tarea en segundo plano envía las pendientes cada 30 segundos. Las notificaciones sobreviven a un reinicio.

- **Una notificación por suceso.** Cada nueva incidencia avisa una vez por regla y destino. Una regresión avisa una vez cada vez que la incidencia pasa de resuelta a regresión. Una regla de sesiones sin crashes o de métrica avisa al empezar a dispararse, no en cada comprobación, y como mucho una vez por hora; vuelve a avisar cuando el valor vuelve a la normalidad. Una regla de versión avisa una vez por actualización y recomendación, solo si es más urgente que la última, y no dice nada cuando la situación mejora. También avisa una vez si una [política](ota-policies.es.md) pausa la distribución. Una regla de servicios del backend [agrupa lo que cae a la vez](service-incidents.es.md#recibe-avisos).
- **Límite de avalancha.** Una regla de nuevas incidencias o regresiones envía como mucho 20 notificaciones por hora. El resto se guarda como `suppressed`, visible en el panel, y no se envía.
- **Reintentos.** Los errores de red, los tiempos agotados (10 s) y las respuestas `408`, `429` y `5xx` se reintentan a los 1 min, 5 min, 30 min, 2 h y 6 h, o más tarde si la respuesta lo pide con una cabecera `Retry-After`, hasta 6 h. Tras un `429`, un tiempo agotado o un error de red, las demás notificaciones de ese destino también esperan, al menos 1 min, sin gastar sus intentos. Las API de email también se reintentan tras un `409`, su respuesta mientras un intento anterior sigue en curso, y WhatsApp tras los códigos que usa para sus límites y caídas, sea cual sea el estado. Los límites de GitHub se reintentan aunque lleguen como un `403`. Las demás respuestas, como un `404` de un webhook borrado, fallan en el momento. Pulso nunca sigue redirecciones.
- **Los fallos quedan registrados.** Una notificación que se da por perdida añade una entrada `alert.failed` al [registro de actividad](audit-log.es.md), con el ID del destino y el motivo (`HTTP 404`, `timeout`, `network error`), nunca su URL.
- **Historial.** Las notificaciones enviadas, fallidas u omitidas se borran a los 30 días.

Los cambios de reglas y las pruebas se registran como `alert.create`, `alert.update`, `alert.delete` y `alert.test`.

## Qué contiene una notificación

Las notificaciones describen la app, no a sus usuarios:

- el nombre de la app y un enlace a la incidencia o a la app en el panel (a partir de `PUBLIC_URL`);
- en incidencias: el tipo de error, el mensaje, el origen y la versión. El mensaje y el origen pasan por el mismo filtro que la [limpieza en el servidor](privacy.es.md#limpieza-en-el-servidor), sean cuales sean los ajustes de privacidad de la app, y se recortan a 300 y 200 caracteres;
- en reglas de sesiones sin crashes: el porcentaje, el umbral, el número de sesiones y la ventana;
- en reglas de métrica: la métrica, el nombre del evento, la condición, el umbral, la ventana, el valor y, en `drops` y `rises`, el valor anterior y el cambio;
- en reglas de versión: la actualización, su canal, runtime y porcentaje, la métrica que empeoró con su diferencia y su rango, el título de una incidencia que alguien anotó y la actualización a la que volver;
- en servicios del backend: el servicio, el entorno y el monitor, cuándo cayó y se recuperó, y por qué, de una lista corta de motivos. Nunca la URL ni las notas.

Nunca incluyen IDs de usuario ni de sesión, trazas, breadcrumbs, datos del dispositivo ni propiedades de eventos. El texto para Slack y Discord se escapa, Slack no convierte en enlace ninguna dirección que contenga, Teams lo muestra sin formato, Telegram, GitHub y Jira lo muestran como código, sin enlaces ni menciones, y los mensajes de Discord no pueden mencionar a `@everyone`, a roles ni a usuarios.
