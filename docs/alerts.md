# Outbound alerts

English · [Español](alerts.es.md) · [Privacy](privacy.md) · [Security policy](../SECURITY.md)

Pulso can notify you on Slack, Microsoft Teams, Discord, Telegram, WhatsApp, email or a webhook when something goes wrong in an app, or when its usage or revenue changes, and open a ticket in GitHub Issues or Jira for each new error. It can also send [scheduled digests](digests.md).

| Rule                | Fires when                                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| New issue           | An error or crash arrives with a fingerprint Pulso has not seen before for that app                                                                 |
| Regression          | A new occurrence arrives for an issue marked as resolved                                                                                            |
| Crash-free sessions | The share of sessions without a crash, over a time window, falls below a threshold, and again when it recovers                                      |
| Metric              | Events, sessions, active users, errors or net revenue cross a limit or change week over week, and again when back to normal                         |
| Release             | An OTA update does worse than the one before it and Pulso [recommends](release-recommendations.md) to look into it, pause it or consider a rollback |
| Backend services    | A [monitored service](service-incidents.md) is down, again when it recovers, and before its TLS certificate expires                                 |

[Destinations](alert-destinations.md) are set by whoever runs the server. People who manage an app choose which destinations each rule notifies in the app's **Alerts** section. The dashboard and the API only show a destination's ID, name and type, never its URL, API key or recipients.

## Create rules

Open an app, then **Setup › Alerts**. Members with the **manage** permission (owners, admins and API tokens with the `manage` scope) can:

- create, edit, pause and delete rules;
- send a test notification to a destination (5 per destination every 10 minutes).

Everyone who can read the app sees its rules, their state and the last 50 notifications with their status, attempts and last error.

| Setting                 | Rules                     | Default       | Range                                                                             |
| ----------------------- | ------------------------- | ------------- | --------------------------------------------------------------------------------- |
| Crashes only            | New issue, regression     | Off           |                                                                                   |
| Threshold               | Crash-free sessions       | 99%           | 50 to 100%                                                                        |
| Window                  | Crash-free sessions       | 24 h          | 1 to 168 h                                                                        |
| Minimum sessions        | Crash-free sessions       | 100           | 1 or more                                                                         |
| Metric                  | Metric                    |               | `events`, `sessions`, `active_users`, `errors`, `revenue`                         |
| Event name              | Metric (`events`)         | All           | 1 to 200 characters                                                               |
| Condition               | Metric                    |               | `above`, `below`, `drops`, `rises`                                                |
| Threshold               | Metric                    |               | A value for `above` and `below`; a percentage for `drops` (up to 100) and `rises` |
| Window                  | Metric                    | 24 h          | 1 to 168 h                                                                        |
| Minimum baseline        | Metric (`drops`, `rises`) | 20            | 1 or more                                                                         |
| Recommendation          | Release                   | `investigate` | `investigate`, `pause`, `consider_rollback`, or anything more urgent              |
| Environment             | Backend services          | All           | Up to 80 characters                                                               |
| Reminders, certificates | Backend services          | On            |                                                                                   |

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

`kind` is `new_issue` or `regression` (with optional `fatalOnly`), `crash_free` (with `threshold`, `windowHours` and `minSessions`), `metric` (with `metric`, `condition`, `threshold`, and optionally `eventName`, `windowHours` and `minBaseline`), `release` (with optional `minAction`), or `service` (with optional `environment`, `reminders` and `certificates`).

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

## Delivery, deduplication and retries

Pulso writes each notification to an outbox in the same database transaction as the data that caused it, and a background task sends pending notifications every 30 seconds. A notification survives a restart.

- **One notification per event.** Each new issue notifies once per rule and destination. A regression notifies once each time the issue goes from resolved back to regressed. A crash-free or metric rule notifies when it starts firing, not on every check, and at most once an hour; it notifies again when the value is back to normal. A release rule notifies once for each update and recommendation, only when it is more urgent than the last one, and says nothing when things improve. It also notifies once if a [policy](ota-policies.md) pauses the rollout. A rule about backend services [groups what falls together](service-incidents.md#get-notified).
- **Flood limit.** A new-issue or regression rule sends at most 20 notifications an hour. The rest are kept as `suppressed`, visible in the dashboard, and not sent.
- **Retries.** Network errors, timeouts (10 s), `408`, `429` and `5xx` answers are retried after 1 min, 5 min, 30 min, 2 h and 6 h, or later when the answer has a `Retry-After` header that asks for it, up to 6 h. After a `429`, a timeout or a network error, the other notifications for that destination wait too, at least 1 min, without using up their attempts. Email APIs also get a retry after a `409`, their answer while an earlier attempt is still in progress, and WhatsApp after the codes it uses for limits and outages, whatever their status. GitHub's limits are retried even when they come as a `403`. Other answers, such as `404` from a deleted webhook, fail at once. Pulso never follows redirects.
- **Failures are audited.** A notification that gives up adds an `alert.failed` entry to the [audit log](audit-log.md), with the destination ID and the reason (`HTTP 404`, `timeout`, `network error`), never its URL.
- **History.** Sent, failed and suppressed notifications are deleted after 30 days.

Rule changes and test notifications are audited as `alert.create`, `alert.update`, `alert.delete` and `alert.test`.

## What a notification contains

Notifications carry facts about the app, not about its users:

- the app name and a link to the issue or app in the dashboard (built from `PUBLIC_URL`);
- for issues: the error type, message, culprit and release. The message and culprit go through the same scrubber as [server-side scrubbing](privacy.md#server-side-scrubbing), whatever the app's privacy settings, and are cut to 300 and 200 characters;
- for crash-free rules: the rate, threshold, number of sessions and window;
- for metric rules: the metric, event name, condition, threshold, window, value and, for `drops` and `rises`, the earlier value and the change;
- for release rules: the update, its channel, runtime and percentage, the metric that got worse with its difference and range, the title of an incident that someone wrote down, and the update to go back to;
- for backend services: the service, environment and monitor, when it fell and recovered, and why, from a short list of reasons. Never the URL or the notes.

They never include user IDs, session IDs, stack traces, breadcrumbs, device info or event properties. Slack and Discord text is escaped, Slack turns no address in it into a link, Teams shows it without formatting, Telegram, GitHub and Jira show it as code, without links or mentions, and Discord messages cannot mention `@everyone`, roles or users.
