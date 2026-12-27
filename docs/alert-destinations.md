# Alert destinations

English · [Español](alert-destinations.es.md) · [Alerts](alerts.md) · [Digests](digests.md)

[Alerts](alerts.md) and [digests](digests.md) reach the destinations set by whoever runs the server: Slack, Microsoft Teams, Discord, Telegram, WhatsApp, email or any webhook.

## Configure destinations

Set `PULSO_ALERT_DESTINATIONS` to a JSON array, or put the same JSON in a file and set `PULSO_ALERT_DESTINATIONS_FILE` to its path. Set one of them, never both. The JSON holds webhook URLs and API keys, so treat it like `ADMIN_TOKEN`: keep it in a secret store or a file only the server can read.

```json
[
  {
    "id": "ops",
    "name": "Ops webhook",
    "type": "webhook",
    "url": "https://hooks.example.invalid/pulso",
    "secret": "a-random-string-of-at-least-16-characters"
  },
  { "id": "slack-alerts", "name": "Slack #alerts", "type": "slack", "url": "https://hooks.slack.com/services/T000/B000/XXXX" },
  {
    "id": "teams",
    "name": "Teams alerts",
    "type": "teams",
    "url": "https://defaultXXXX.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/XXXX/triggers/manual/paths/invoke?api-version=1&sp=XXXX&sv=1.0&sig=XXXX"
  },
  {
    "id": "discord",
    "name": "Discord #incidencias",
    "type": "discord",
    "url": "https://discord.com/api/webhooks/123/XXXX",
    "locale": "es"
  },
  {
    "id": "oncall",
    "name": "On-call email",
    "type": "email",
    "endpoint": "https://api.resend.com/emails",
    "apiKey": "re_XXXX",
    "from": "Pulso <alerts@example.invalid>",
    "to": ["oncall@example.invalid"]
  }
]
```

| Field      | Types   | Notes                                                                                                                                                        |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`       | All     | 1-40 lowercase letters, digits, `_` or `-`. Rules reference it, so keep it stable                                                                            |
| `name`     | All     | Shown in the dashboard                                                                                                                                       |
| `type`     | All     | `webhook`, `slack`, `teams`, `discord`, `email`, [`telegram`](#telegram) or [`whatsapp`](#whatsapp)                                                          |
| `locale`   | All     | `en` (default) or `es`: language of the notification text                                                                                                    |
| `url`      | Webhook | Any `https://` URL                                                                                                                                           |
| `secret`   | Webhook | Optional, 16 characters or more. Signs every request (see [Verify webhooks](#verify-webhooks))                                                               |
| `url`      | Slack   | An [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks) on `hooks.slack.com`, or `hooks.slack-gov.com` for GovSlack |
| `url`      | Teams   | The URL of a Workflows webhook on `api.powerplatform.com` (see [Microsoft Teams](#microsoft-teams))                                                          |
| `url`      | Discord | A channel webhook on `discord.com/api/webhooks/…`                                                                                                            |
| `endpoint` | Email   | `https://` URL of an HTTP email API that accepts `{ from, to, subject, text }` with a bearer key, such as Resend's `/emails`                                 |
| `apiKey`   | Email   | Sent as `Authorization: Bearer …`                                                                                                                            |
| `from`     | Email   | Sender address the email API accepts                                                                                                                         |
| `to`       | Email   | 1 to 20 recipients                                                                                                                                           |

Pulso checks the configuration at start and refuses to run when it is invalid. The error names the entry and field, never its value. Every URL must use HTTPS; Slack, Teams and Discord URLs must be on their official hosts.

With Docker Compose, pass the variable through in `docker-compose.yml` (it is already listed) or mount a file:

```sh
PULSO_ALERT_DESTINATIONS="$(cat alert-destinations.json)" docker compose up -d
```

Restart the server after changing destinations. Removing a destination makes its pending notifications fail with `destination not configured`; rules keep the ID until someone edits them.

### Microsoft Teams

Pulso posts to a channel through a webhook of the Workflows app:

1. In Teams, open **More options (…)** next to the channel and choose **Workflows**.
2. Pick a webhook template, such as **Send webhook alerts to a channel**, and save it. If it asks who can trigger the workflow, choose **Anyone**: Pulso has no Microsoft account to sign in with.
3. Copy the webhook's URL whole, with everything after the `?`. Its `sig` lets anyone who has it post to the channel, so keep it secret.

Then send a test notification from the dashboard and look for it in the channel. Teams accepts a request before it posts the message, so **Delivered** in Pulso means that the workflow received it. If nothing appears, check the workflow's run history in Power Automate.

- Teams shows the messages as sent by Workflows, not by Pulso.
- The workflow belongs to the person who created it. Add a second owner, so alerts don't stop when that person leaves.
- Webhooks on `webhook.office.com` don't work: Microsoft retired them [in May 2026](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook). Pulso doesn't accept the older workflow URLs on `logic.azure.com` either. Copy the current URL from the workflow.

### Telegram

A bot posts to a person, a group or a channel:

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and copy the token it gives you. Whoever has it controls the bot, so keep it secret.
2. Let the bot reach the chat. For a group, add it as a member. For a channel, add it as an administrator that can post messages. For yourself, open the bot and send it `/start`.
3. Find the chat's ID. A public group or channel can use its `@name`. For the rest, send a message in the chat, open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`. Groups and channels have a negative one.

```json
{
  "id": "telegram",
  "name": "Telegram team",
  "type": "telegram",
  "botToken": "123456789:XXXXXXXXXXXXXXXXXXXXXXXX",
  "chatId": "-1001234567890"
}
```

| Field      | Notes                                                   |
| ---------- | ------------------------------------------------------- |
| `botToken` | The token from @BotFather                               |
| `chatId`   | The chat's ID, or `@name` for a public group or channel |
| `threadId` | Optional. Number of a topic, in a group with topics     |

If a group becomes a supergroup, its ID changes and Telegram answers `HTTP 400`. Copy the new one.

### WhatsApp

Pulso sends through Meta's [WhatsApp Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview), with your own business number. WhatsApp only delivers messages that a business starts when they use a template that Meta approved, so you create one first:

1. Create an app with the WhatsApp product in [Meta for Developers](https://developers.facebook.com/apps) and add the number that will send. Copy its **phone number ID**, which is not the number itself.
2. Create a system user in Meta Business settings and give it access to the app, the WhatsApp account and its Messaging account, and generate a token with the `whatsapp_business_messaging` permission. The token that the app's page shows expires in a day.
3. In WhatsApp Manager, create a template in the **Utility** category named `pulso_alert`, in English (`en`), with this body and an example for each variable. Then wait until it is approved.

```text
Pulso alert: {{1}}

{{2}}

See it in Pulso: {{3}}

Sent by your Pulso server.
```

```json
{
  "id": "whatsapp-ana",
  "name": "WhatsApp Ana",
  "type": "whatsapp",
  "phoneNumberId": "100000000000000",
  "accessToken": "EAAXXXX",
  "to": "+15555550100"
}
```

| Field           | Notes                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| `phoneNumberId` | ID of the number that sends                                                                                |
| `accessToken`   | The system user's token                                                                                    |
| `to`            | Who gets it, with `+` and the country code. Add a destination for each person, and ask them first          |
| `template`      | Optional. Name of the template, `pulso_alert` by default. It must have three variables, in the order above |
| `language`      | Optional. Language code of the template, such as `en_US`. By default, the same as `locale`                 |

- The first variable is the title, the second the details in one line of up to 500 characters, and the third the link. A long digest is cut, so an email or a channel suits digests better.
- Meta charges for these messages, by the recipient's country.
- Meta accepts a message before it delivers it, so **Delivered** in Pulso means that Meta took it.
- When Meta refuses a message, the notification shows its code, such as `HTTP 400 (132001)` for a template that doesn't exist in that language or isn't approved. Look it up in [Meta's list](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes).

## Verify webhooks

A generic webhook receives a JSON `POST`:

```json
{
  "type": "pulso.alert",
  "version": 1,
  "id": "delivery id",
  "kind": "new_issue",
  "app": { "id": "app id", "name": "Shop" },
  "title": "[Shop] New issue",
  "text": "TypeError: Cannot read properties of undefined\nRelease: 2.3.0",
  "facts": { "issueId": "…", "type": "TypeError", "message": "…", "culprit": "…", "release": "2.3.0", "fatal": 1 },
  "url": "https://pulso.example.invalid/#/apps/…/errors/…",
  "at": 1767225600000
}
```

`kind` is `new_issue`, `regression`, `crash_free`, `crash_free_recovered`, `metric`, `metric_recovered`, `test` or `digest` (see [Digest webhooks](digests.md#digest-webhooks)). Use the `x-pulso-delivery` header to ignore a retry you already processed. When the destination has a `secret`, `x-pulso-signature` is `sha256=` followed by the hex HMAC-SHA256 of `${x-pulso-timestamp}.${raw body}`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const verify = (secret: string, timestamp: string, body: string, header: string) => {
  const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
  const fresh = Math.abs(Date.now() - Number(timestamp)) < 5 * 60_000;
  return fresh && expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
};
```

Email destinations get an `idempotency-key` header with the delivery ID, so APIs that support it don't send the same email twice.
