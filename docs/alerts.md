# Outbound alerts

English · [Español](alerts.es.md) · [Privacy](privacy.md) · [Security policy](../SECURITY.md)

Pulso can notify a webhook, a Slack or Discord channel or an email address when something goes wrong in an app:

| Rule                | Fires when                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| New issue           | An error or crash arrives with a fingerprint Pulso has not seen before for that app                            |
| Regression          | A new occurrence arrives for an issue marked as resolved                                                       |
| Crash-free sessions | The share of sessions without a crash, over a time window, falls below a threshold, and again when it recovers |

Destinations are set by whoever runs the server. People who manage an app choose which destinations each rule notifies in the app's **Alerts** section. The dashboard and the API only show a destination's ID, name and type, never its URL, API key or recipients.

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

| Field      | Types   | Notes                                                                                                                        |
| ---------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `id`       | All     | 1-40 lowercase letters, digits, `_` or `-`. Rules reference it, so keep it stable                                            |
| `name`     | All     | Shown in the dashboard                                                                                                       |
| `type`     | All     | `webhook`, `slack`, `discord` or `email`                                                                                     |
| `locale`   | All     | `en` (default) or `es`: language of the notification text                                                                    |
| `url`      | Webhook | Any `https://` URL                                                                                                           |
| `secret`   | Webhook | Optional, 16 characters or more. Signs every request (see [Verify webhooks](#verify-webhooks))                               |
| `url`      | Slack   | An [incoming webhook](https://api.slack.com/messaging/webhooks) on `hooks.slack.com`                                         |
| `url`      | Discord | A channel webhook on `discord.com/api/webhooks/…`                                                                            |
| `endpoint` | Email   | `https://` URL of an HTTP email API that accepts `{ from, to, subject, text }` with a bearer key, such as Resend's `/emails` |
| `apiKey`   | Email   | Sent as `Authorization: Bearer …`                                                                                            |
| `from`     | Email   | Sender address the email API accepts                                                                                         |
| `to`       | Email   | 1 to 20 recipients                                                                                                           |

Pulso checks the configuration at start and refuses to run when it is invalid. The error names the entry and field, never its value. Every URL must use HTTPS; Slack and Discord URLs must be on their official hosts.

With Docker Compose, pass the variable through in `docker-compose.yml` (it is already listed) or mount a file:

```sh
PULSO_ALERT_DESTINATIONS="$(cat alert-destinations.json)" docker compose up -d
```

Restart the server after changing destinations. Removing a destination makes its pending notifications fail with `destination not configured`; rules keep the ID until someone edits them.

## Create rules

Open an app, then **Configuration › Alerts**. Members with the **manage** permission (owners, admins and API tokens with the `manage` scope) can:

- create, edit, pause and delete rules;
- send a test notification to a destination (5 per destination every 10 minutes).

Everyone who can read the app sees its rules, their state and the last 50 notifications with their status, attempts and last error.

| Setting          | Rules                 | Default | Range      |
| ---------------- | --------------------- | ------- | ---------- |
| Crashes only     | New issue, regression | Off     |            |
| Threshold        | Crash-free sessions   | 99%     | 50 to 100% |
| Window           | Crash-free sessions   | 24 h    | 1 to 168 h |
| Minimum sessions | Crash-free sessions   | 100     | 1 or more  |

The same API backs the dashboard:

| Route                                    | Permission | Body                                      |
| ---------------------------------------- | ---------- | ----------------------------------------- |
| `GET /api/alerts/destinations`           | `read`     |                                           |
| `GET /api/apps/:appId/alerts`            | `read`     |                                           |
| `POST /api/apps/:appId/alerts`           | `manage`   | `{ name, kind, destinations, enabled, …}` |
| `PUT /api/apps/:appId/alerts/:ruleId`    | `manage`   | Same as `POST`                            |
| `DELETE /api/apps/:appId/alerts/:ruleId` | `manage`   |                                           |
| `POST /api/apps/:appId/alerts/test`      | `manage`   | `{ destination }`                         |

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/alerts \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Crash-free 99.5%","kind":"crash_free","destinations":["slack-alerts"],"threshold":99.5,"windowHours":24,"minSessions":200}'
```

`kind` is `new_issue` or `regression` (with optional `fatalOnly`), or `crash_free` (with `threshold`, `windowHours` and `minSessions`).

## Delivery, deduplication and retries

Pulso writes each notification to an outbox in the same database transaction as the data that caused it, and a background task sends pending notifications every 30 seconds. A notification survives a restart.

- **One notification per event.** Each new issue notifies once per rule and destination. A regression notifies once each time the issue goes from resolved back to regressed. A crash-free rule notifies when it crosses below the threshold, not on every check, and at most once an hour; it notifies again when the rate is back at or above the threshold.
- **Flood limit.** A new-issue or regression rule sends at most 20 notifications an hour. The rest are kept as `suppressed`, visible in the dashboard, and not sent.
- **Retries.** Network errors, timeouts (10 s), `408`, `429` and `5xx` answers are retried after 1 min, 5 min, 30 min, 2 h and 6 h. Other answers, such as `404` from a deleted webhook, fail at once. Pulso never follows redirects.
- **Failures are audited.** A notification that gives up adds an `alert.failed` entry to the [audit log](../SECURITY.md#audit-log-and-security-center), with the destination ID and the reason (`HTTP 404`, `timeout`, `network error`), never its URL.
- **History.** Sent, failed and suppressed notifications are deleted after 30 days.

Rule changes and test notifications are audited as `alert.create`, `alert.update`, `alert.delete` and `alert.test`.

## What a notification contains

Notifications carry facts about the app, not about its users:

- the app name and a link to the issue or app in the dashboard (built from `PUBLIC_URL`);
- for issues: the error type, message, culprit and release. The message and culprit go through the same scrubber as [server-side scrubbing](privacy.md#server-side-scrubbing), whatever the app's privacy settings, and are cut to 300 and 200 characters;
- for crash-free rules: the rate, threshold, number of sessions and window.

They never include user IDs, session IDs, stack traces, breadcrumbs, device info or event properties. Slack and Discord text is escaped, and Discord messages cannot mention `@everyone`, roles or users.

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

`kind` is `new_issue`, `regression`, `crash_free`, `crash_free_recovered` or `test`. Use the `x-pulso-delivery` header to ignore a retry you already processed. When the destination has a `secret`, `x-pulso-signature` is `sha256=` followed by the hex HMAC-SHA256 of `${x-pulso-timestamp}.${raw body}`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const verify = (secret: string, timestamp: string, body: string, header: string) => {
  const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
  const fresh = Math.abs(Date.now() - Number(timestamp)) < 5 * 60_000;
  return fresh && expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
};
```

Email destinations get an `idempotency-key` header with the delivery ID, so APIs that support it don't send the same email twice.
