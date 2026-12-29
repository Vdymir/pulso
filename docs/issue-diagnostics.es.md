# Diagnóstico de incidencias

[English](issue-diagnostics.md) · Español · [Registro de versiones](release-registry.es.md) · [Privacidad](privacy.es.md) · [Protocolo](../protocol/issue-diagnostic.md)

Investiga un error fuera de Pulso: en tu editor, con otra persona o con un agente de programación. Pulso reúne lo que sabe de una incidencia en un archivo JSON, sin los datos personales ni los secretos que reconoce.

## Descárgalo

Abre **Estabilidad → Errores**, elige una incidencia y pulsa **Descargar diagnóstico (JSON)** al final de la página. Necesitas acceso de lectura (`read`) a la app, y los SDK no necesitan cambios.

Con la API, usa un token que solo pueda leer esa app:

```sh
export PULSO_URL="https://example.invalid"
export PULSO_TOKEN="pat_..."
export APP_ID="..." ISSUE_ID="..."

curl -fsS "$PULSO_URL/api/apps/$APP_ID/issues/$ISSUE_ID/diagnostic?days=30" \
  -H "Authorization: Bearer $PULSO_TOKEN" -o diagnostic.json
```

`days` indica cuántos días de cifras diarias incluye: 30 de forma predeterminada y 90 como máximo. Añade `occurrence` para describir un caso distinto del último: `GET /api/apps/$APP_ID/issues/$ISSUE_ID/occurrences` enumera los más representativos.

## Investiga con un agente

El [servidor MCP](mcp.es.md) da a un agente la misma información en partes más pequeñas, con un token que solo tiene el alcance `read`:

| Herramienta               | Qué responde                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_issue_diagnostic`  | El diagnóstico completo, en 48 KiB como máximo                                                                                                 |
| `pulso_issue_occurrences` | El último caso, el más antiguo que se conserva y uno de cada plataforma, versión, actualización OTA y gravedad, con cuántos hay iguales        |
| `pulso_issue_timeline`    | Los pasos previos, las peticiones y las trazas de rendimiento en una sola lista, con los milisegundos que faltaban para el error               |
| `pulso_issue_traces`      | Las trazas de rendimiento de esa sesión, con sus spans más largos                                                                              |
| `pulso_issue_release`     | La versión, el commit y el repositorio si hay uno solo registrado, sus archivos y despliegues, y las versiones en las que se vio la incidencia |

Pide, por ejemplo: «Investiga el fallo que afecta a más gente en mi app. Di qué está registrado y qué deduces». El agente encuentra la incidencia con `pulso_list_issues`, compara sus casos e indica el que quiere en `occurrenceId`:

```json
{ "appId": "APP_ID", "issueId": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID" }
```

En una cronología, `link` distingue lo que la app envió dentro del error (`reported`) de lo que Pulso unió por persona, sesión y tiempo (`same_session`):

```json
{
  "timeline": [
    { "kind": "breadcrumb", "link": "reported", "beforeMs": 1200, "category": "navigation", "message": "/checkout" },
    { "kind": "request", "link": "same_session", "beforeMs": 480, "method": "POST", "path": "/orders/:id", "status": 500 }
  ]
}
```

Una petición que falla justo antes del error es una pista, no la causa. El agente solo lee: no puede cambiar la incidencia, y Pulso no abre tu repositorio. Para tener en tu máquina el código exacto de esa versión, usa [`pulso checkout`](issue-checkout.es.md), y después [`pulso reproduce`](issue-reproduction.es.md) para volver a ver el error.

## Qué contiene

| Parte          | Contenido                                                                                                                                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `facts`        | Lo registrado sobre el último caso: traza, pasos previos, dispositivo, versión, peticiones y trazas de rendimiento. También el impacto y el historial de toda la incidencia                                                                   |
| `inferences`   | Lo que Pulso deduce y puede estar mal, como el frame que parece culpable. Cada una dice en qué se basa y por qué dudar                                                                                                                        |
| `reproduction` | Si alguien consiguió que el error volviera a ocurrir. Por ahora siempre dice que no: el resultado de [`pulso reproduce`](issue-reproduction.es.md) se puede vincular a la incidencia como [intento de corrección](issue-fixes.es.md), no aquí |
| `handling`     | Qué se dejó fuera o se recortó, y cuándo borrar el archivo                                                                                                                                                                                    |

Las peticiones y las trazas de rendimiento son de la misma persona y sesión, en los 5 minutos anteriores al error. Que estén ahí no las convierte en su causa. Si tu backend [continúa la traza](distributed-traces.es.md), cada petición dice además qué servicio respondió, cuánto tardó y si falló allí.

Para sacarle más partido:

- **Commit.** [Registra tus versiones](release-registry.es.md) desde CI y [decláralas en la app](deployment-context.es.md). Si no hay un único commit registrado, `facts.release.source` dice por qué no se conoce, en lugar de adivinarlo.
- **Traza legible.** Sube los source maps o los [archivos de depuración nativos](symbolication.es.md). `facts.stack.status` dice si se usaron.
- **Peticiones y trazas de rendimiento.** Necesitan el módulo de [rendimiento](performance.es.md) y el consentimiento de la persona.

## Antes de compartirlo

- **Revísalo.** Pulso solo toma campos conocidos y limpia su texto: emails, tokens, claves, tarjetas, teléfonos, direcciones IP, identificadores largos, y el ID y los rasgos personales del usuario afectado. Nunca incluye cuerpos, cabeceras ni parámetros de las peticiones, etiquetas propias, `extra`, compras ni feedback. Pero ningún patrón reconoce todos los nombres o secretos que alguien escribió en un mensaje.
- **Añade tus claves.** Las [claves extra](privacy.es.md) que limpia tu app también se aplican aquí, aunque la limpieza esté desactivada.
- **No te fíes de su texto.** Cualquiera con la clave pública de tu app puede enviar un error con un mensaje escrito para dar órdenes a un agente. El archivo y las herramientas MCP marcan la telemetría como `untrusted`, pero eso no impide que un agente la obedezca. Dale solo los permisos que necesite y revisa lo que quiera hacer.
- **Bórralo a tiempo.** Pulso no guarda ninguna copia y no puede borrar la tuya, ni siquiera cuando borras al usuario. `handling.deleteAfter` es 30 días después, o antes si el caso caduca en Pulso.

El archivo pesa 128 KiB como máximo. Si algo no cabe, primero se quita lo más antiguo y `handling.truncated` dice dónde. Cada descarga, y cada respuesta a un agente, queda en el [registro de actividad](audit-log.es.md) con quién la hizo y la incidencia, nunca con su contenido.
