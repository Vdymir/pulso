# Registro de actividad

[English](audit-log.md) · Español · [Centro de seguridad](security-center.es.md) · [Política de seguridad](../SECURITY.es.md)

Los administradores abren **Seguridad** en el panel, junto a **Acceso**, y consultan el registro de auditoría en **Registro de actividad**. También está disponible en la API.

## Quién puede consultarlos

Solo el propietario y los miembros con el rol `admin`. Los tokens de API nunca pueden tener el permiso `admin`, así que ningún token `pat_...` puede leer el registro ni las comprobaciones, tenga los alcances que tenga. Un script debe usar `ADMIN_TOKEN` como token Bearer. Ese uso cuenta como uso del token del propietario como Bearer, así que la comprobación `owner_bearer` muestra un aviso durante los 30 días siguientes. Los miembros `admin` los consultan en el panel. Los demás roles y tokens reciben HTTP 403, y el intento queda registrado como `access.denied`.

## Qué guarda el registro de actividad

Pulso registra cada acción del panel o de la API que cambia algo y termina bien, además de los eventos de inicio de sesión y los accesos denegados de la tabla. Las lecturas no se registran, salvo las exportaciones de datos de usuarios. Cada entrada tiene:

| Campo     | Contenido                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | Hora, en milisegundos desde la época Unix                                                                                                                                         |
| `actor`   | `kind` (`owner`, `member` o `token`), `id`, `name` (el email del miembro, el nombre del token u `Owner`) y `via` (`session` o `bearer`). `null` en los inicios de sesión fallidos |
| `appId`   | La app afectada, si la hay                                                                                                                                                        |
| `action`  | Una de las acciones de la tabla siguiente                                                                                                                                         |
| `target`  | Lo afectado: un miembro, un token, la clave de un flag, una incidencia, el seudónimo de un usuario final o el email probado en un inicio de sesión fallido                        |
| `details` | Datos adicionales, como el nuevo rol de un miembro, los alcances y la caducidad de un token o el estado de un flag                                                                |
| `client`  | La dirección del cliente que vio el servidor. Consulta [Direcciones de los clientes](#direcciones-de-los-clientes)                                                                |

| Acción                                                            | Se registra cuando                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.login`                                                      | Alguien entra al panel. `details.method` es `password` o `token` (`ADMIN_TOKEN`)                                                                                                                                                                                                                        |
| `auth.login_failed`                                               | Falla un inicio de sesión. Con contraseña, el destino es el email que se probó                                                                                                                                                                                                                          |
| `auth.logout`                                                     | Alguien cierra sesión                                                                                                                                                                                                                                                                                   |
| `auth.invite_accepted`                                            | Una persona acepta una invitación y elige su contraseña                                                                                                                                                                                                                                                 |
| `auth.password_changed`, `auth.password_failed`                   | Un miembro cambia su contraseña, o escribe mal la actual                                                                                                                                                                                                                                                |
| `auth.sessions_closed`                                            | Alguien cierra sus demás sesiones. `details.closed` indica cuántas                                                                                                                                                                                                                                      |
| `access.denied`                                                   | Un miembro con sesión o un token válido llama a una ruta sin el permiso necesario (`reason: "permission"`) o a una app que no está en su lista (`reason: "app"`)                                                                                                                                        |
| `member.invite`, `member.update`, `member.reset`, `member.remove` | Un administrador invita, edita, envía una nueva invitación o elimina a un miembro                                                                                                                                                                                                                       |
| `token.create`, `token.revoke`                                    | Un administrador crea o revoca un token de API                                                                                                                                                                                                                                                          |
| `app.create`, `app.update`, `app.rotate_key`, `app.delete`        | Se crea una app, cambia su nombre, sus [módulos](modules.es.md) o su signing secret de RevenueCat, recibe una nueva clave pública o se elimina                                                                                                                                                          |
| `privacy.update`                                                  | Cambian los ajustes de limpieza o de conservación de una app. `details.deleted` cuenta las filas borradas en ese momento                                                                                                                                                                                |
| `app.limits`                                                      | Cambia el límite de ingesta de una app. `details.eventsPerMinute` es el límite nuevo, `0` si no tiene o `null` si usa el del servidor                                                                                                                                                                   |
| `user.export`, `user.erase`                                       | Se exportan o se borran los datos de un usuario final                                                                                                                                                                                                                                                   |
| `flag.update`, `flag.delete`                                      | Se crea, cambia o elimina un feature flag                                                                                                                                                                                                                                                               |
| `issue.update`, `feedback.update`                                 | Cambia el estado de una incidencia o de un reporte de feedback                                                                                                                                                                                                                                          |
| `report.create`, `report.update`, `report.delete`                 | Se crea, cambia o borra un informe guardado                                                                                                                                                                                                                                                             |
| `cohort.create`, `cohort.update`, `cohort.delete`                 | Se crea, cambia o borra una cohorte. Los detalles guardan los tipos de sus condiciones, nunca sus valores                                                                                                                                                                                               |
| `experiment.create`, `experiment.update`, `experiment.delete`     | Se crea, cambia (también al empezar o detenerse) o borra un experimento                                                                                                                                                                                                                                 |
| `survey.create`, `survey.update`, `survey.delete`                 | Se crea, cambia o borra una encuesta. Los detalles guardan su nombre, estado y número de preguntas, nunca preguntas ni respuestas                                                                                                                                                                       |
| `survey.start`, `survey.stop`                                     | Una encuesta empieza o deja de enviarse a las apps                                                                                                                                                                                                                                                      |
| `alert.create`, `alert.update`, `alert.delete`, `alert.test`      | Se crea, cambia o borra una regla de alerta, o alguien envía una notificación de prueba a un destino                                                                                                                                                                                                    |
| `alert.failed`                                                    | Pulso da por perdida una notificación. El destino afectado va en `target`, y los detalles guardan el número de intentos y el último error                                                                                                                                                               |
| `digest.create`, `digest.update`, `digest.delete`, `digest.test`  | Se crea, cambia o borra un resumen programado, o se envía con «Enviar ahora». Los detalles guardan su nombre, frecuencia e IDs de destino, nunca sus cifras                                                                                                                                             |
| `sourcemap.upload`                                                | Se sube un source map                                                                                                                                                                                                                                                                                   |
| `debugfile.upload`, `debugfile.delete`                            | Se sube o se borra un archivo de depuración (mapping de R8, dSYM o símbolos ELF)                                                                                                                                                                                                                        |
| `ota.settings`                                                    | Se activan o desactivan las [actualizaciones OTA](ota.es.md), o se añade un certificado. Los detalles guardan su ID de clave                                                                                                                                                                            |
| `ota.publish`                                                     | Se publica una actualización OTA. El destino es su ID, y los detalles guardan el canal, las plataformas y las versiones de runtime, el porcentaje si es gradual y las distribuciones que terminó                                                                                                        |
| `ota.rollout`                                                     | Una [distribución gradual](ota-rollouts.es.md) avanza, se pausa, se reanuda, se completa o se cancela. El destino es el ID de la actualización, y los detalles guardan el canal, la plataforma, la versión de runtime, el estado y el porcentaje, antes y después                                       |
| `ota.rollout.auto_pause`                                          | Pulso pausa por su cuenta una distribución, como permite una [política](ota-policies.es.md). No tiene autor. El destino es el ID de la actualización, y los detalles guardan la métrica, la recomendación y quién aprobó la política                                                                    |
| `ota.policy.approve`, `ota.policy.revoke`                         | Alguien permite las pausas automáticas en un canal, o las revoca. El destino es el canal, y los detalles guardan la revisión                                                                                                                                                                            |
| `recommendation.settings`                                         | Cambian los umbrales de las [recomendaciones de versiones](release-recommendations.es.md). Los detalles guardan los que cambiaron, antes y después                                                                                                                                                      |
| `incident.create`, `incident.update`, `incident.delete`           | Se anota, cambia o borra una incidencia externa a la app. Los detalles guardan su título, sus fechas y su plataforma                                                                                                                                                                                    |
| `release.register`, `deployment.register`                         | CI registra una versión o un despliegue en el [registro de versiones](release-registry.es.md), o les añade archivos o plataformas. El destino es su ID, y los detalles guardan el commit y los archivos nuevos, o la versión, el entorno y las plataformas nuevas. No se anota si se repite sin cambios |
| `release.delete`, `deployment.delete`                             | Alguien borra uno del registro. Los detalles guardan lo que decía                                                                                                                                                                                                                                       |

Pulso nunca registra:

- Contraseñas, ni siquiera las escritas en inicios de sesión fallidos, `ADMIN_TOKEN`, los secretos de los tokens de API, las cookies de sesión ni los enlaces de invitación.
- Los signing secrets de RevenueCat. Un cambio se registra como `"signingSecret": "set"` o `"removed"`.
- Los IDs de los usuarios finales. Las exportaciones y los borrados guardan un seudónimo: `sha256:` seguido de los primeros 16 caracteres hexadecimales del hash SHA-256 del ID. No lleva sal, así que quien conozca un ID puede calcular su seudónimo y compararlo: la entrada demuestra que se atendió la solicitud sin guardar el ID.
- Las peticiones sin credenciales válidas (HTTP 401), las que fallan por otros motivos, el tráfico de los SDK a `/v1` y los webhooks de RevenueCat.

Pulso conserva las entradas 365 días y borra las más antiguas al arrancar y después cada hora. Este plazo no se puede configurar y no sigue los ajustes de conservación de las apps. Las entradas se mantienen aunque se elimine su app o su miembro, y ninguna API permite editarlas ni borrarlas. Las copias de seguridad de la base de datos también contienen el registro.

## Direcciones de los clientes

El campo `client` es la dirección de la conexión TCP que llegó a Pulso. Por defecto Pulso no lee `X-Forwarded-For`, porque cualquier cliente puede falsificarla. Detrás de un proxy inverso, como espera el despliegue con Docker, todas las entradas mostrarían entonces la dirección del proxy o la puerta de enlace de Docker, y todos los clientes compartirían el límite de intentos de inicio de sesión. Pon `TRUST_PROXY=1` cuando haya exactamente un proxy inverso delante de Pulso que añada la dirección del cliente a `X-Forwarded-For`: Pulso usará la última dirección de esa cabecera. Actívalo solo si los clientes no pueden llegar a Pulso sin pasar por ese proxy, como ocurre con la publicación del puerto en `127.0.0.1` por defecto.

## Consultar el registro con la API

`GET /api/audit` devuelve primero las entradas más recientes. Parámetros de consulta:

| Parámetro | Significado                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `limit`   | Entradas por página, de 1 a 200. Por defecto 50                                                              |
| `before`  | El valor `next` de la página anterior. `next` es `null` en la última página                                  |
| `action`  | Una acción exacta, como `auth.login_failed`, o una categoría, como `flag` para `flag.update` y `flag.delete` |
| `appId`   | Solo las entradas de una app                                                                                 |
| `actorId` | Solo las entradas de un miembro o un token, por su ID                                                        |

```sh
export PULSO_URL="https://example.invalid"
export PULSO_ADMIN_TOKEN="$(cat secrets/admin_token)" # ADMIN_TOKEN. Los tokens de API reciben HTTP 403

# Las 50 entradas más recientes
curl -fsS "$PULSO_URL/api/audit" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Inicios de sesión fallidos, 100 por página. Para la siguiente, añade &before= con el valor "next" de la respuesta
curl -fsS "$PULSO_URL/api/audit?action=auth.login_failed&limit=100" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Comprobaciones del Centro de seguridad
curl -fsS "$PULSO_URL/api/security" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"
```

Una página tiene este aspecto:

```json
{
  "entries": [
    {
      "id": "Xq3v9TmL2kPa",
      "at": 1766140800000,
      "appId": "APP_ID",
      "actor": { "kind": "member", "id": "MEMBER_ID", "name": "ana@example.com", "via": "session" },
      "action": "flag.update",
      "target": "new_checkout",
      "details": { "type": "boolean", "enabled": true, "rules": 0, "rollout": null },
      "client": "203.0.113.7"
    }
  ],
  "next": 812
}
```
