# Scheduled digests

English · [Español](digests.es.md) · [Alerts](alerts.md)

A digest is a daily or weekly summary of an app's main numbers, sent to the same [destinations](alert-destinations.md#configure-destinations) as alerts, so a team sees how the app is doing without opening the dashboard. People with the **manage** permission create them in **Setup › Alerts › Digests**; an app can have up to 10. Everyone who can read the app sees them.

| Setting      | Notes                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------- |
| Name         | 1 to 80 characters                                                                                |
| Destinations | 1 to 5                                                                                            |
| Frequency    | `daily` or `weekly`                                                                               |
| Weekday      | Weekly only: 1 (Monday) to 7 (Sunday)                                                             |
| Hour         | 0 to 23, on the clock of the time zone                                                            |
| Time zone    | An IANA name such as `Europe/Madrid`. `UTC` by default. Fixed offsets (`+02:00`) are not accepted |
| Enabled      | A paused digest is not sent                                                                       |

## What a digest says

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

## Schedule rules

- The first digest goes out at the next scheduled time. Creating, editing or resuming a digest never sends a past one.
- There is one delivery per digest, destination and period, also across restarts. It goes through the same [outbox](alerts.md#delivery-deduplication-and-retries) as alerts, with the same retries.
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

## Digest webhooks

A digest uses the same envelope and signature as alerts, with `kind` `digest`. `facts` holds the numbers; `value`, `previous` and `change` are null when unknown, and `netRevenue` is absent without RevenueCat data. The figures of a [module](modules.md) that the app does not use are absent too, and its top lists are empty:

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
