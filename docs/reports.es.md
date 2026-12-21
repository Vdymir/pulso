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

## Descargar como CSV

**Descargar CSV**, en un gráfico, tabla o lista, guarda esas cifras para una hoja de cálculo: los gráficos, listas y desgloses del Resumen, los widgets de los informes guardados, eventos y pantallas, embudos y rutas, atribución, retención, ingresos y cohortes de LTV, versiones, rendimiento, experimentos, recuentos de respuestas de encuestas y el portafolio. El botón se oculta cuando no hay nada que descargar.

El archivo se genera en el navegador con lo que la vista ya cargó, así que respeta los filtros en pantalla y tus permisos. Una lista que solo muestra las primeras filas exporta esas filas y ninguna más.

- Los valores van sin formato: punto decimal, sin separador de miles, tasas y porcentajes como proporciones de 0 a 1, dinero en USD, días como `YYYY-MM-DD` (UTC) y fechas con hora en ISO 8601. La cabecera indica la unidad y los valores desconocidos son celdas vacías, no cero.
- El formato es RFC 4180 (comas, CRLF) en UTF-8 con marca de orden de bytes. Si tu hoja de cálculo espera punto y coma, importa el archivo y elige la coma como separador en lugar de abrirlo con doble clic.
- Los nombres de eventos, campañas y similares vienen de tus apps. El texto que empieza por `=`, `+`, `-`, `@`, un tabulador o un retorno de carro, también después de un punto y coma, lleva delante un `'`, para que la hoja de cálculo no lo ejecute como fórmula.

No se pueden descargar listas de personas, eventos sin agregar, transacciones, sesiones, trazas, feedback, respuestas de texto de encuestas ni el registro de auditoría, y las tablas de incidencias omiten los mensajes de error. Los valores de propiedades de eventos se exportan tal como los enviaron tus apps: revísalos antes de compartir un archivo.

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
