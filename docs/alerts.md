# Outbound alerts

English · [Español](alerts.es.md) · [Privacy](privacy.md) · [Security policy](../SECURITY.md)

Pulso can notify a webhook, a Slack, Microsoft Teams or Discord channel or an email address when something goes wrong in an app, or when its usage or revenue changes. It can also send [scheduled digests](#scheduled-digests).

| Rule                | Fires when                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| New issue           | An error or crash arrives with a fingerprint Pulso has not seen before for that app                                         |
| Regression          | A new occurrence arrives for an issue marked as resolved                                                                    |
| Crash-free sessions | The share of sessions without a crash, over a time window, falls below a threshold, and again when it recovers              |
| Metric              | Events, sessions, active users, errors or net revenue cross a limit or change week over week, and again when back to normal |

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
| `type`     | All     | `webhook`, `slack`, `teams`, `discord` or `email`                                                                                                            |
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

## Create rules

Open an app, then **Setup › Alerts**. Members with the **manage** permission (owners, admins and API tokens with the `manage` scope) can:

- create, edit, pause and delete rules;
- send a test notification to a destination (5 per destination every 10 minutes).

Everyone who can read the app sees its rules, their state and the last 50 notifications with their status, attempts and last error.

| Setting          | Rules                     | Default | Range                                                                             |
| ---------------- | ------------------------- | ------- | --------------------------------------------------------------------------------- |
| Crashes only     | New issue, regression     | Off     |                                                                                   |
| Threshold        | Crash-free sessions       | 99%     | 50 to 100%                                                                        |
| Window           | Crash-free sessions       | 24 h    | 1 to 168 h                                                                        |
| Minimum sessions | Crash-free sessions       | 100     | 1 or more                                                                         |
| Metric           | Metric                    |         | `events`, `sessions`, `active_users`, `errors`, `revenue`                         |
| Event name       | Metric (`events`)         | All     | 1 to 200 characters                                                               |
| Condition        | Metric                    |         | `above`, `below`, `drops`, `rises`                                                |
| Threshold        | Metric                    |         | A value for `above` and `below`; a percentage for `drops` (up to 100) and `rises` |
| Window           | Metric                    | 24 h    | 1 to 168 h                                                                        |
| Minimum baseline | Metric (`drops`, `rises`) | 20      | 1 or more                                                                         |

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

`GET /api/apps/:appId/alerts` also returns the last 50 notifications in `deliveries`. Their `summary` is in English; add `?locale=es` to read it in Spanish, whatever language each destination uses.

`kind` is `new_issue` or `regression` (with optional `fatalOnly`), `crash_free` (with `threshold`, `windowHours` and `minSessions`), or `metric` (with `metric`, `condition`, `threshold`, and optionally `eventName`, `windowHours` and `minBaseline`).

## Metric rules

A metric rule reads one number over the last `windowHours`:

| `metric`       | Value                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------- |
| `events`       | Tracked events and screen views. With `eventName`, only tracked events with that name     |
| `sessions`     | Sessions started in the window                                                            |
| `active_users` | Distinct users with a session started in the window                                       |
| `errors`       | Error and crash reports                                                                   |
| `revenue`      | Net revenue in USD from RevenueCat: purchases minus refunds, without sandbox transactions |

`above` and `below` compare that value with `threshold`. `drops` and `rises` compare it with the same window exactly 7 days earlier, which cancels weekday and time-of-day patterns, and fire when the change is at least `threshold` percent. For example, this rule warns when events stop arriving after a release:

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/alerts \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Events dropped","kind":"metric","destinations":["slack-alerts"],"metric":"events","condition":"drops","threshold":50,"windowHours":6}'
```

- A metric rule is checked every 5 minutes, and right after you change what it watches.
- `drops` and `rises` are not evaluated while the earlier window holds less than `minBaseline` (20 by default, in the metric's unit), because percentages of tiny numbers are noise.
- `below`, `drops` and `rises` are not evaluated until the app has been sending data for the whole span they read: one window for `below`, 7 days plus one window for the others. For revenue that means production RevenueCat events. A [retention period](privacy.md) shorter than that span keeps these rules from being evaluated.
- While a rule cannot be evaluated it keeps its state. So a `drops` rule that is firing stays firing if, a week later, its baseline is the outage itself; it recovers once both windows can be compared again.
- Apps that queue data offline deliver it late, so very short windows can read low for a while.

## Scheduled digests

A digest is a daily or weekly summary of an app's main numbers, sent to the same destinations, so a team sees how the app is doing without opening the dashboard. People with the **manage** permission create them in **Setup › Alerts › Digests**; an app can have up to 10. Everyone who can read the app sees them.

| Setting      | Notes                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------- |
| Name         | 1 to 80 characters                                                                                |
| Destinations | 1 to 5                                                                                            |
| Frequency    | `daily` or `weekly`                                                                               |
| Weekday      | Weekly only: 1 (Monday) to 7 (Sunday)                                                             |
| Hour         | 0 to 23, on the clock of the time zone                                                            |
| Time zone    | An IANA name such as `Europe/Madrid`. `UTC` by default. Fixed offsets (`+02:00`) are not accepted |
| Enabled      | A paused digest is not sent                                                                       |

### What a digest says

It covers the last complete day (daily) or the last 7 complete days (weekly) in its time zone, and states the dates and the zone. Each number is compared with the same number of days before:

| Number              | Meaning                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Active users        | Distinct users with a session started in the period, as on the dashboard                             |
| Sessions            | Sessions started in the period                                                                       |
| Crash-free sessions | Percentage of those sessions without a crash. The change is in percentage points                     |
| New issues          | Issues first seen in the period, with the 3 that reached most users: type, title and number of users |
| Net revenue (USD)   | Production purchases minus refunds from RevenueCat. Left out when the app has no RevenueCat data     |
| Top events          | The 5 most tracked event names (screen views are not included)                                       |

The dashboard counts days in UTC, so a digest in another time zone can differ slightly from it.

A digest says **no data** rather than showing 0%, and gives no change when there is nothing to compare with: the app did not exist or was not yet sending data for the whole earlier period, that period held zero, or an [error retention period](privacy.md) of at most both periods has deleted its issues.

### Schedule rules

- The first digest goes out at the next scheduled time. Creating, editing or resuming a digest never sends a past one.
- There is one delivery per digest, destination and period, also across restarts. It goes through the outbox below, with the same retries.
- If the server was down at the scheduled time, the latest missed digest is sent when it comes back, as long as it is less than 24 hours late. Otherwise it is skipped.
- On the days the clocks change, a day lasts 23 or 25 hours. An hour that does not exist is moved forward by the gap, and an hour that happens twice means the first one: still exactly one digest.
- The server computes at most one digest every 30 seconds, so several digests due at the same hour go out a little apart.

**Send now** queues the current digest, marked as a test. It shares the limit of test notifications: 5 per destination every 10 minutes.

```sh
curl -X POST https://pulso.example.invalid/api/apps/APP_ID/digests \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -d '{"name":"Monday summary","destinations":["slack-alerts"],"frequency":"weekly","weekday":1,"hour":9,"timeZone":"Europe/Madrid"}'
```

| Route                                          | Permission | Body                                                                       |
| ---------------------------------------------- | ---------- | -------------------------------------------------------------------------- |
| `GET /api/apps/:appId/alerts`                  | `read`     | The response includes `digests`, each with `nextRunAt` (null while paused) |
| `POST /api/apps/:appId/digests`                | `manage`   | `{ name, destinations, frequency, weekday, hour, timeZone, enabled }`      |
| `PUT /api/apps/:appId/digests/:digestId`       | `manage`   | Same as `POST`                                                             |
| `DELETE /api/apps/:appId/digests/:digestId`    | `manage`   |                                                                            |
| `POST /api/apps/:appId/digests/:digestId/send` | `manage`   |                                                                            |

Changes and "Send now" are audited as `digest.create`, `digest.update`, `digest.delete` and `digest.test`. Deleting a digest also removes its notifications, pending and past.

### Digest webhooks

A digest uses the same envelope and signature as alerts, with `kind` `digest`. `facts` holds the numbers; `value`, `previous` and `change` are null when unknown, and `netRevenue` is absent without RevenueCat data:

```json
{
  "type": "pulso.alert",
  "version": 1,
  "id": "delivery id",
  "kind": "digest",
  "app": { "id": "app id", "name": "Shop" },
  "title": "[Shop] Daily digest",
  "text": "2026-06-09 (Europe/Madrid)\nChanges are against the day before.\nActive users: 120 (+20% from 100)\n…",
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

Digests carry aggregates only, never user IDs or anything about one user. Issue titles and event names are scrubbed like the text of issue alerts and cut to 120 and 80 characters.

## Delivery, deduplication and retries

Pulso writes each notification to an outbox in the same database transaction as the data that caused it, and a background task sends pending notifications every 30 seconds. A notification survives a restart.

- **One notification per event.** Each new issue notifies once per rule and destination. A regression notifies once each time the issue goes from resolved back to regressed. A crash-free or metric rule notifies when it starts firing, not on every check, and at most once an hour; it notifies again when the value is back to normal.
- **Flood limit.** A new-issue or regression rule sends at most 20 notifications an hour. The rest are kept as `suppressed`, visible in the dashboard, and not sent.
- **Retries.** Network errors, timeouts (10 s), `408`, `429` and `5xx` answers are retried after 1 min, 5 min, 30 min, 2 h and 6 h, or later when the answer has a `Retry-After` header that asks for it, up to 6 h. After a `429`, a timeout or a network error, the other notifications for that destination wait too, at least 1 min, without using up their attempts. Email APIs also get a retry after a `409`, their answer while an earlier attempt is still in progress. Other answers, such as `404` from a deleted webhook, fail at once. Pulso never follows redirects.
- **Failures are audited.** A notification that gives up adds an `alert.failed` entry to the [audit log](../SECURITY.md#audit-log-and-security-center), with the destination ID and the reason (`HTTP 404`, `timeout`, `network error`), never its URL.
- **History.** Sent, failed and suppressed notifications are deleted after 30 days.

Rule changes and test notifications are audited as `alert.create`, `alert.update`, `alert.delete` and `alert.test`.

## What a notification contains

Notifications carry facts about the app, not about its users:

- the app name and a link to the issue or app in the dashboard (built from `PUBLIC_URL`);
- for issues: the error type, message, culprit and release. The message and culprit go through the same scrubber as [server-side scrubbing](privacy.md#server-side-scrubbing), whatever the app's privacy settings, and are cut to 300 and 200 characters;
- for crash-free rules: the rate, threshold, number of sessions and window;
- for metric rules: the metric, event name, condition, threshold, window, value and, for `drops` and `rises`, the earlier value and the change.

They never include user IDs, session IDs, stack traces, breadcrumbs, device info or event properties. Slack and Discord text is escaped, Slack turns no address in it into a link, Teams shows it without formatting, and Discord messages cannot mention `@everyone`, roles or users.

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

`kind` is `new_issue`, `regression`, `crash_free`, `crash_free_recovered`, `metric`, `metric_recovered`, `test` or `digest` (see [Digest webhooks](#digest-webhooks)). Use the `x-pulso-delivery` header to ignore a retry you already processed. When the destination has a `secret`, `x-pulso-signature` is `sha256=` followed by the hex HMAC-SHA256 of `${x-pulso-timestamp}.${raw body}`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

const verify = (secret: string, timestamp: string, body: string, header: string) => {
  const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
  const fresh = Math.abs(Date.now() - Number(timestamp)) < 5 * 60_000;
  return fresh && expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
};
```

Email destinations get an `idempotency-key` header with the delivery ID, so APIs that support it don't send the same email twice.
