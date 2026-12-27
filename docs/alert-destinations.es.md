# Destinos de alertas

[English](alert-destinations.md) · Español · [Alertas](alerts.es.md) · [Resúmenes](digests.es.md)

Las [alertas](alerts.es.md) y los [resúmenes](digests.es.md) llegan a los destinos que define quien administra el servidor: Slack, Microsoft Teams, Discord, Telegram, WhatsApp, email o cualquier webhook. Los errores nuevos también pueden abrir un ticket en GitHub Issues o Jira.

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
| `type`     | Todos   | `webhook`, `slack`, `teams`, `discord`, `email`, [`telegram`](#telegram), [`whatsapp`](#whatsapp), [`github`](#github-issues) o [`jira`](#jira)                 |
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

### Telegram

Un bot publica en el chat de una persona, un grupo o un canal:

1. En Telegram, abre [@BotFather](https://t.me/BotFather), envía `/newbot` y copia el token que te da. Quien lo tenga controla el bot, así que mantenlo en secreto.
2. Da acceso al bot al chat. En un grupo, añádelo como miembro. En un canal, añádelo como administrador que pueda publicar mensajes. Para ti, abre el bot y envíale `/start`.
3. Busca el ID del chat. Un grupo o canal público puede usar su `@nombre`. En los demás, envía un mensaje en el chat, abre `https://api.telegram.org/bot<TOKEN>/getUpdates` y copia `chat.id`. El de los grupos y canales es negativo.

```json
{
  "id": "telegram",
  "name": "Telegram del equipo",
  "type": "telegram",
  "botToken": "123456789:XXXXXXXXXXXXXXXXXXXXXXXX",
  "chatId": "-1001234567890",
  "locale": "es"
}
```

| Campo      | Notas                                                   |
| ---------- | ------------------------------------------------------- |
| `botToken` | El token de @BotFather                                  |
| `chatId`   | El ID del chat, o `@nombre` en un grupo o canal público |
| `threadId` | Opcional. Número de un tema, en un grupo con temas      |

Si un grupo se convierte en supergrupo, su ID cambia y Telegram responde `HTTP 400`. Copia el nuevo.

### WhatsApp

Pulso envía por la [API de WhatsApp en la nube](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview) de Meta, con tu propio número de empresa. WhatsApp solo entrega los mensajes que inicia una empresa si usan una plantilla aprobada por Meta, así que primero hay que crearla:

1. Crea una app con el producto WhatsApp en [Meta for Developers](https://developers.facebook.com/apps) y añade el número que enviará. Copia su **identificador de número de teléfono**, que no es el número.
2. Crea un usuario del sistema en la configuración del negocio de Meta y dale acceso a la app, a la cuenta de WhatsApp y a su cuenta de mensajería, y genera un token con el permiso `whatsapp_business_messaging`. El token que muestra la página de la app caduca en un día.
3. En el administrador de WhatsApp, crea una plantilla de la categoría **Utilidad** llamada `pulso_alert`, en español (`es`), con este cuerpo y un ejemplo para cada variable. Después, espera a que la aprueben.

```text
Alerta de Pulso: {{1}}

{{2}}

Míralo en Pulso: {{3}}

Enviado por tu servidor de Pulso.
```

```json
{
  "id": "whatsapp-ana",
  "name": "WhatsApp de Ana",
  "type": "whatsapp",
  "phoneNumberId": "100000000000000",
  "accessToken": "EAAXXXX",
  "to": "+15555550100",
  "locale": "es"
}
```

| Campo           | Notas                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `phoneNumberId` | Identificador del número que envía                                                                            |
| `accessToken`   | El token del usuario del sistema                                                                              |
| `to`            | Quien lo recibe, con `+` y el código del país. Añade un destino por persona, y pídele permiso antes           |
| `template`      | Opcional. Nombre de la plantilla, `pulso_alert` por defecto. Debe tener tres variables, en el orden de arriba |
| `language`      | Opcional. Código de idioma de la plantilla, como `es_MX`. Por defecto, el mismo que `locale`                  |

- La primera variable es el título, la segunda el detalle en una línea de hasta 500 caracteres y la tercera el enlace. Un resumen largo se corta, así que para los resúmenes va mejor un email o un canal.
- Meta cobra por estos mensajes, según el país de quien los recibe.
- Meta acepta un mensaje antes de entregarlo, así que **Entregada** en Pulso significa que Meta lo recibió.
- Cuando Meta rechaza un mensaje, la notificación muestra su código, como `HTTP 400 (132001)` si la plantilla no existe en ese idioma o no está aprobada. Búscalo en la [lista de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes).

### GitHub Issues

Pulso abre una incidencia en un repositorio por cada error nuevo. Cuando el error reaparece, comenta en esa misma incidencia y la reabre si estaba cerrada.

1. En GitHub, crea un [token de acceso personal específico](https://github.com/settings/personal-access-tokens/new) solo para ese repositorio, con **Issues: Read and write**. Con una cuenta hecha para esto, las incidencias no aparecen como tuyas.
2. Añade el destino, y una regla de **Nueva incidencia** y otra de **Regresión** que lo usen.

```json
{
  "id": "github",
  "name": "GitHub tienda",
  "type": "github",
  "repo": "tu-org/tienda",
  "token": "github_pat_XXXX",
  "labels": ["crash"],
  "locale": "es"
}
```

| Campo    | Notas                                                             |
| -------- | ----------------------------------------------------------------- |
| `repo`   | `propietario/nombre`, en github.com                               |
| `token`  | El token. Cuando caduca, las notificaciones fallan con `HTTP 401` |
| `labels` | Opcional, hasta 10 etiquetas                                      |

**En un repositorio público cualquiera puede leer las incidencias.** Pulso quita emails, tokens y números de tarjeta de los mensajes de error, pero usa uno privado si los tuyos pueden contener algo más.

### Jira

Pulso crea una incidencia en un proyecto de Jira Cloud por cada error nuevo, y comenta en esa misma cuando el error reaparece. No la reabre, porque cada proyecto tiene sus propios estados.

1. Con la cuenta que creará las incidencias, genera un [token de API](https://id.atlassian.com/manage-profile/security/api-tokens). La cuenta necesita permiso para crear incidencias y añadir comentarios en el proyecto.
2. Añade el destino, y una regla de **Nueva incidencia** y otra de **Regresión** que lo usen.

```json
{
  "id": "jira",
  "name": "Jira SHOP",
  "type": "jira",
  "url": "https://tu-sitio.atlassian.net",
  "email": "pulso-bot@example.invalid",
  "apiToken": "ATATTXXXX",
  "project": "SHOP",
  "issueType": "Error",
  "locale": "es"
}
```

| Campo       | Notas                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`       | Tu sitio. Para un token con ámbitos, `https://api.atlassian.com/ex/jira/` y el ID de la nube, que muestra `https://tu-sitio.atlassian.net/_edge/tenant_info` |
| `email`     | La cuenta del token                                                                                                                                          |
| `apiToken`  | El token. Un token con ámbitos necesita `write:jira-work`                                                                                                    |
| `project`   | La clave del proyecto: `SHOP` en `SHOP-123`                                                                                                                  |
| `issueType` | Opcional, `Bug` por defecto. Debe existir en el proyecto, con el nombre que tiene allí                                                                       |
| `labels`    | Opcional, hasta 10 etiquetas, sin espacios                                                                                                                   |

`HTTP 400` significa que Jira rechazó los campos: el tipo de incidencia no existe en el proyecto, o el proyecto exige un campo que Pulso no rellena.

### Cómo funcionan los gestores de incidencias

- Solo aceptan reglas de **Nueva incidencia** y **Regresión**. Las métricas, las sesiones sin crashes y los resúmenes van a los demás destinos.
- Cada error tiene un ticket por repositorio o proyecto, aunque lo envíen dos reglas. Si alguien borra el ticket, la siguiente regresión abre otro.
- **Abrir ticket de prueba** crea uno de verdad. Ciérralo cuando lo hayas visto.
- Cerrar un ticket no resuelve la incidencia en Pulso. Resuélvela también allí, para que Pulso avise si reaparece.
- Si el gestor recibe la petición pero su respuesta se pierde, el reintento puede abrir un segundo ticket.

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

`kind` es `new_issue`, `regression`, `crash_free`, `crash_free_recovered`, `metric`, `metric_recovered`, `test` o `digest` (ver [Webhooks de resúmenes](digests.es.md#webhooks-de-resúmenes)). Usa la cabecera `x-pulso-delivery` para ignorar un reintento que ya procesaste. Si el destino tiene `secret`, `x-pulso-signature` vale `sha256=` seguido del HMAC-SHA256 en hexadecimal de `${x-pulso-timestamp}.${cuerpo sin modificar}`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const verify = (secret: string, timestamp: string, body: string, header: string) => {
  const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
  const fresh = Math.abs(Date.now() - Number(timestamp)) < 5 * 60_000;
  return fresh && expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
};
```

Los destinos de email reciben la cabecera `idempotency-key` con el ID del envío, para que las APIs que la admiten no manden el mismo email dos veces.
