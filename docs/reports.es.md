# Informes guardados

[English](reports.md) · Español · [Privacidad](privacy.es.md)

Los informes guardados son paneles que construyes tú para una app. Cada informe tiene un nombre, un rango de fechas, filtros opcionales y hasta 12 widgets en el orden que elijas. Abre **Informes** en una app para verlos, crearlos y volver a abrirlos.

## Widgets

| Widget                  | Muestra                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| Cifra                   | Una métrica del rango, comparada con el periodo de la misma duración justo anterior                   |
| Tendencia diaria        | Una métrica por día UTC                                                                               |
| Eventos principales     | Los eventos o pantallas más frecuentes y cuántos usuarios los enviaron (hasta 20 filas)               |
| Desglose                | Sesiones, usuarios activos o sesiones sin crashes por plataforma o versión de la app (hasta 20 filas) |
| Incidencias principales | Las incidencias con más errores en el rango, opcionalmente solo crashes (hasta 20 filas)              |

Los widgets Cifra y Tendencia diaria miden usuarios activos, sesiones, sesiones sin crashes, eventos, errores o crashes. La métrica de eventos cuenta eventos y pantallas, o solo un evento si indicas su nombre. Los días sin sesiones no tienen porcentaje sin crashes, en lugar de uno perfecto.

Elige **Editar informe** para cambiar el nombre o añadir, editar, mover o quitar widgets, y después **Guardar informe**. Nada se guarda hasta entonces, y **Descartar cambios** vuelve a la versión guardada.

## Rangos de fechas y filtros

Un informe usa los últimos 1 a 365 días, que avanzan con el calendario, o fechas fijas de 366 días como máximo. Los días son UTC y un rango nunca pasa de la hora actual.

Los filtros limitan todos los widgets a algunas plataformas (hasta 10) o versiones de la app (hasta 20). Las listas de filtros sugieren los valores vistos en los últimos 90 días.

## Quién puede ver y cambiar un informe

| Visibilidad | Quién lo ve                                   | Quién puede editarlo                          | Quién puede borrarlo                               |
| ----------- | --------------------------------------------- | --------------------------------------------- | -------------------------------------------------- |
| Privado     | Solo la persona o el token de API que lo creó | Quien lo creó, con el permiso de escritura    | Quien lo creó                                      |
| Compartido  | Todos los que pueden leer la app              | Cualquiera con permiso de escritura en la app | Quien lo creó, o alguien con el permiso de gestión |

Solo quien creó un informe puede cambiar su visibilidad. El informe privado de otra persona es invisible para los demás, incluidos los administradores, y la API responde 404. Los lectores pueden abrir informes compartidos y probar otras fechas y filtros, pero no guardarlos. Cuando un administrador quita a un miembro, se borran sus informes privados y se conservan los compartidos.

Cada informe tiene un número de revisión. Al guardar se envía la revisión que abriste y, si alguien guardó el informe entretanto, Pulso responde 409 en lugar de sobrescribir su trabajo. Recarga el informe y vuelve a aplicar tus cambios.

Crear, actualizar y borrar un informe queda en el [registro de actividad](../SECURITY.es.md) como `report.create`, `report.update` y `report.delete`, con el nombre, la visibilidad y el número de widgets. Al quitar un miembro se registra cuántos informes privados se borraron.

## Límites

Ejecutar un informe solo lee datos y todas las consultas están acotadas:

- Una app guarda hasta 100 informes y un informe hasta 12 widgets.
- Cada consulta filtra por app y por un rango de 366 días como máximo sobre columnas indexadas. Las listas devuelven 20 filas como máximo.
- Cada ejecución tiene un presupuesto de 3 segundos. Los widgets que queden después se devuelven sin calcular, y el panel te pide acortar el rango o quitar widgets.

## API

Todas las rutas necesitan una sesión del panel o un token con acceso a la app. Las rutas `GET` y `preview` necesitan el permiso de lectura y las demás el de escritura.

| Método y ruta                                 | Qué hace                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| `GET /api/apps/:appId/reports`                | Lista los informes que puedes ver                                          |
| `POST /api/apps/:appId/reports`               | Crea un informe (201)                                                      |
| `GET /api/apps/:appId/reports/:reportId`      | Devuelve un informe                                                        |
| `PUT /api/apps/:appId/reports/:reportId`      | Guarda un informe. Envía la `revision` que editaste; 409 si está desfasada |
| `DELETE /api/apps/:appId/reports/:reportId`   | Borra un informe (204)                                                     |
| `GET /api/apps/:appId/reports/:reportId/data` | Ejecuta un informe guardado                                                |
| `POST /api/apps/:appId/reports/preview`       | Ejecuta una definición sin guardar                                         |
| `GET /api/apps/:appId/reports/options`        | Sugiere plataformas, versiones y nombres de evento de los últimos 90 días  |

El cuerpo de un informe tiene esta forma:

```json
{
  "name": "Salud semanal",
  "description": "Lo que revisamos los lunes",
  "visibility": "shared",
  "definition": {
    "range": { "type": "relative", "days": 7 },
    "filters": { "platforms": ["ios"], "appVersions": [] },
    "widgets": [
      { "id": "users", "type": "kpi", "metric": "active_users" },
      { "id": "purchases", "type": "trend", "metric": "events", "event": "purchase", "title": "Compras" },
      { "id": "versions", "type": "breakdown", "dimension": "app_version", "metric": "crash_free_sessions", "limit": 5 },
      { "id": "crashes", "type": "top_issues", "fatalOnly": true, "limit": 10 }
    ]
  }
}
```

Usa `{ "type": "absolute", "from": "2026-06-01", "to": "2026-06-30" }` para fechas fijas. Los ID de widget tienen de 1 a 40 letras, dígitos, `_` o `-` y son únicos dentro del informe.

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" https://pulso.example.invalid/api/apps/APP_ID/reports/REPORT_ID/data
```
