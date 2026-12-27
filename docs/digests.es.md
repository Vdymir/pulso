# Resúmenes programados

[English](digests.md) · Español · [Alertas](alerts.es.md)

Un resumen es un informe diario o semanal de las cifras principales de una app, enviado a los mismos [destinos](alert-destinations.es.md#configurar-destinos) que las alertas, para que el equipo vea cómo va sin abrir el panel. Quien tiene el permiso **manage** los crea en **Configuración › Alertas › Resúmenes**; una app puede tener hasta 10. Todo el que puede leer la app los ve.

| Ajuste       | Notas                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Nombre       | De 1 a 80 caracteres                                                                                      |
| Destinos     | De 1 a 5                                                                                                  |
| Frecuencia   | `daily` (diaria) o `weekly` (semanal)                                                                     |
| Día          | Solo semanal: de 1 (lunes) a 7 (domingo)                                                                  |
| Hora         | De 0 a 23, en el reloj de la zona horaria                                                                 |
| Zona horaria | Un nombre IANA como `Europe/Madrid`. `UTC` por defecto. No se admiten desplazamientos fijos como `+02:00` |
| Activado     | Un resumen en pausa no se envía                                                                           |

## Qué dice un resumen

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

## Reglas de programación

- El primer resumen sale en la siguiente hora programada. Crear, editar o reanudar un resumen nunca envía uno pasado.
- Hay un envío por resumen, destino y periodo, también tras reinicios. Pasa por la misma [bandeja de salida](alerts.es.md#envío-deduplicación-y-reintentos) que las alertas, con los mismos reintentos.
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

## Webhooks de resúmenes

Un resumen usa el mismo sobre y la misma firma que las alertas, con `kind` `digest`. `facts` lleva las cifras; `value`, `previous` y `change` son null cuando no se conocen, y `netRevenue` no aparece sin datos de RevenueCat. Tampoco aparecen las cifras de un [módulo](modules.es.md) que la app no usa, y sus listas van vacías:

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
