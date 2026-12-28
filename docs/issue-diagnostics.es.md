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

`days` indica cuántos días de cifras diarias incluye: 30 de forma predeterminada y 90 como máximo.

## Qué contiene

| Parte          | Contenido                                                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `facts`        | Lo registrado sobre el último caso: traza, pasos previos, dispositivo, versión, peticiones y trazas de rendimiento. También el impacto y el historial de toda la incidencia |
| `inferences`   | Lo que Pulso deduce y puede estar mal, como el frame que parece culpable. Cada una dice en qué se basa y por qué dudar                                                      |
| `reproduction` | Si alguien consiguió que el error volviera a ocurrir. Por ahora siempre dice que no, porque Pulso todavía no registra reproducciones                                        |
| `handling`     | Qué se dejó fuera o se recortó, y cuándo borrar el archivo                                                                                                                  |

Las peticiones y las trazas de rendimiento son de la misma persona y sesión, en los 5 minutos anteriores al error. Que estén ahí no las convierte en su causa.

Para sacarle más partido:

- **Commit.** [Registra tus versiones](release-registry.es.md) desde CI y [decláralas en la app](deployment-context.es.md). Si no hay un único commit registrado, `facts.release.source` dice por qué no se conoce, en lugar de adivinarlo.
- **Traza legible.** Sube los source maps o los [archivos de depuración nativos](symbolication.es.md). `facts.stack.status` dice si se usaron.
- **Peticiones y trazas de rendimiento.** Necesitan el módulo de [rendimiento](performance.es.md) y el consentimiento de la persona.

## Antes de compartirlo

- **Revísalo.** Pulso solo toma campos conocidos y limpia su texto: emails, tokens, claves, tarjetas, teléfonos, direcciones IP, identificadores largos, y el ID y los rasgos personales del usuario afectado. Nunca incluye cuerpos, cabeceras ni parámetros de las peticiones, etiquetas propias, `extra`, compras ni feedback. Pero ningún patrón reconoce todos los nombres o secretos que alguien escribió en un mensaje.
- **Añade tus claves.** Las [claves extra](privacy.es.md) que limpia tu app también se aplican aquí, aunque la limpieza esté desactivada.
- **No te fíes de su texto.** Cualquiera con la clave pública de tu app puede enviar un error con un mensaje escrito para dar órdenes a un agente. El archivo marca su telemetría como `untrusted`. Dáselo al agente como datos, y solo con los permisos que necesite.
- **Bórralo a tiempo.** Pulso no guarda ninguna copia y no puede borrar la tuya, ni siquiera cuando borras al usuario. `handling.deleteAfter` es 30 días después, o antes si el caso caduca en Pulso.

El archivo pesa 128 KiB como máximo. Si algo no cabe, primero se quita lo más antiguo y `handling.truncated` dice dónde. Cada descarga queda en el [registro de actividad](audit-log.es.md) con quién la hizo y la incidencia, nunca con su contenido.
