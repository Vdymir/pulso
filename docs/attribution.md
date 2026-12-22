# Campaign attribution

[Español](attribution.es.md) · [Privacy](privacy.md)

Under **Behavior → Attribution** the dashboard shows which campaigns bring new users and sessions, and how many of them reach a conversion event. Pulso keeps only five campaign fields, the `utm_*` query parameters without their prefix: `source`, `medium`, `campaign`, `term` and `content`.

## Send campaigns

Call `trackCampaign` when the app opens from a link. Each SDK reads the `utm_*` parameters itself and never sends or stores the URL.

```ts
import { campaignFromUrl } from "@vdymirlabs/pulso";

const campaign = campaignFromUrl(window.location.href); // web landing page or React Native deep link
if (campaign) pulso.trackCampaign(campaign);
```

```swift
.onOpenURL { url in
  if let campaign = PulsoCampaign(url: url) { Task { await pulso.trackCampaign(campaign) } }
}
```

```kotlin
PulsoCampaign.fromUrl(intent.data?.toString() ?: "")?.let(pulso::trackCampaign) // Android
```

```kotlin
PulsoCampaign.fromUrl(link)?.let(pulso::trackCampaign)                             // Kotlin Multiplatform
```

```dart
final campaign = PulsoCampaign.fromUri(uri);
if (campaign != null) pulso.trackCampaign(campaign);
```

You can also pass values you already have, for example from an install referrer or a link router: `pulso.trackCampaign({ source: "newsletter", medium: "email", campaign: "spring" })` in JavaScript, or `PulsoCampaign(source: "newsletter", medium: "email")` in the native SDKs.

Every SDK applies the same rules before sending:

- Only the five fields are sent, as a `track` event named `campaign_open`. Super properties are not added to it.
- Values are trimmed and cut to 100 characters. Values that contain `://`, `@`, `?`, `&` or `=` are dropped, so a URL, query string or email cannot slip in.
- Nothing is sent when source, medium and campaign are all missing, or without analytics consent.

The server applies the same rules again and stores no other prop from `campaign_open`, so events sent by older SDKs or direct HTTP clients are cleaned too. Reports read events stored before those rules the same way: a `campaign_open` counts only when source, medium or campaign has a value the rules keep (a number stored by an older client reads as text), and booleans, objects and empty values count as missing. An open without any such value is skipped, so the session's next valid open counts, or the session is direct.

## Models

The dashboard offers the first model as **new users, by their first campaign** and the second as **sessions, by the campaign in them**.

| Model            | Counts                                          | Attributed to                                                                                                                                          |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First user touch | Users whose first session started in the period | The first campaign of that first session. A user whose first session had no campaign stays unattributed, even if a later session came from a campaign. |
| Session          | Sessions that started in the period             | The first campaign reported in the session.                                                                                                            |

Anonymous activity follows the user after `identify`, so a campaign seen before sign-in counts for the signed-in user. With a conversion event, an entry converts when the event happens from its campaign on and inside its window, the same [windows](#windows) the conversion table below uses: by default, within the same session in the session model and within 30 days in the first-user model. A goal before the campaign never counts, even in the same session. With the same goal and window, both tables count the same conversions.

Unknown values are never dropped. A campaign without the grouped field appears as **Unknown source** (or medium, and so on), every source is shown exactly as sent, and sessions without a campaign appear as **Direct or unattributed**.

## API

Members and API tokens with the `read` permission for the app can read the report:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution?days=30&model=first_user&by=source&goal=purchase_completed"
```

| Parameter    | Values                                            | Default                                             |
| ------------ | ------------------------------------------------- | --------------------------------------------------- |
| `model`      | `first_user`, `session`                           | `first_user`                                        |
| `by`         | `source`, `medium`, `campaign`, `term`, `content` | `source`                                            |
| `goal`       | Optional `track` event name, up to 120 characters | None                                                |
| `windowDays` | Whole days from 1 to 365                          | 30 for `first_user`, the same session for `session` |
| `days`       | 1 to 365                                          | 30                                                  |

```json
{
  "model": "first_user",
  "by": "source",
  "goal": "purchase_completed",
  "total": 120,
  "attributed": 80,
  "rows": [
    { "value": "newsletter", "count": 50, "converted": 10, "rate": 0.2 },
    { "value": null, "count": 30, "converted": 3, "rate": 0.1 }
  ],
  "otherRows": 0,
  "unattributed": { "count": 40, "converted": 4, "rate": 0.1 }
}
```

`value: null` is a campaign without the grouped field. `converted` and `rate` are `null` without a goal. At most 100 rows are returned, most common first; `otherRows` says how many were left out.

## Conversion and revenue by campaign

Below the attribution table, **Conversion and revenue by campaign** shows, for a conversion event you pick, what happened after each campaign in either model. Each row is one combination of source, medium and campaign (`—` marks a missing field), sorted by attributed users, plus a **Direct or unattributed** row for entries without a campaign.

| Column              | Meaning                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Users               | Attributed users. In the session model, the distinct users behind the row's sessions.                                     |
| Sessions            | Session model only: attributed sessions.                                                                                  |
| Converted           | Users (first user touch) or sessions (session model) with the goal event inside their window, shown with the denominator. |
| Conversion (95% CI) | Converted divided by the denominator, with a 95% Wilson score interval.                                                   |
| vs. all             | Difference to the rate of all users or sessions in the period, in percentage points.                                      |
| Net revenue         | Production RevenueCat revenue inside the window, net of refunds.                                                          |
| Paying users        | Users whose net revenue inside the window is above zero.                                                                  |
| Revenue per user    | Net revenue divided by attributed users.                                                                                  |

### Windows

Every entry has an anchor: the time of its first `campaign_open`, or the session start when it has no campaign. Goal events and revenue count from the anchor to the end of the window, both included.

| Model            | Default window                                                | With `windowDays`                                                 |
| ---------------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| First user touch | 30 days after the anchor, in any session of the user          | That many days after the anchor                                   |
| Session          | The same session: from the anchor to the session's last event | That many days after the anchor, in any later session of the user |

The window can end after the selected period, so recent users and sessions have had less time to convert than older ones.

### Rules

- A goal event or a purchase before the campaign is never credited to it, even in the same session.
- A user counts once per row. In the session model, a user whose sessions came from two campaigns counts in both rows, and a purchase inside both windows counts in both rows, but only once in each.
- Rows with fewer than 30 users are marked **small sample**: their interval is too wide to rank them against other rows.
- The table describes what happened after each campaign. It does not show that a campaign caused a conversion; users who arrive from different campaigns differ in other ways too.

### What is excluded

- Sandbox revenue, and RevenueCat events that are not linked to a Pulso user.
- Campaigns after the first one in a session, and the `term` and `content` fields, which the conversion table does not group by.
- Goal events from other apps, `screen` events and events outside the window.

When the app has no production revenue from RevenueCat at all, the revenue columns are empty (`null` in the API) instead of zero. Without a goal, the conversion columns are empty, and a row with no users or sessions has no rate instead of 0%.

### Conversion API

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution/conversion?days=30&model=first_user&goal=purchase_completed&windowDays=7"
```

| Parameter    | Values                                            | Default                                             |
| ------------ | ------------------------------------------------- | --------------------------------------------------- |
| `model`      | `first_user`, `session`                           | `first_user`                                        |
| `goal`       | Optional `track` event name, up to 120 characters | None                                                |
| `windowDays` | Whole days from 1 to 365                          | 30 for `first_user`, the same session for `session` |
| `days`       | 1 to 365                                          | 30                                                  |

```json
{
  "model": "first_user",
  "goal": "purchase_completed",
  "windowDays": 7,
  "minUsers": 30,
  "revenueTracked": true,
  "total": 90,
  "attributed": 50,
  "converted": 14,
  "conversion": { "rate": 0.1556, "low": 0.095, "high": 0.2443 },
  "rows": [
    {
      "source": "newsletter",
      "medium": "email",
      "campaign": "spring",
      "users": 50,
      "sessions": null,
      "converters": 10,
      "conversion": { "rate": 0.2, "low": 0.1124, "high": 0.3304 },
      "convertedSessions": null,
      "sessionConversion": null,
      "revenue": 59.94,
      "payingUsers": 6,
      "revenuePerUser": 1.2,
      "smallSample": false
    }
  ],
  "otherRows": 0,
  "unattributed": {
    "users": 40,
    "sessions": null,
    "converters": 4,
    "conversion": { "rate": 0.1, "low": 0.0396, "high": 0.2305 },
    "convertedSessions": null,
    "sessionConversion": null,
    "revenue": 9.99,
    "payingUsers": 1,
    "revenuePerUser": 0.25,
    "smallSample": false
  }
}
```

`total`, `attributed` and `converted` count users in the first-user model and sessions in the session model. In the session model, `sessions`, `convertedSessions` and `sessionConversion` are filled in, and `conversion` is the share of the row's users with at least one converted session. `converters`, `conversion` and the top-level `converted` are `null` without a goal; `revenue`, `payingUsers` and `revenuePerUser` are `null` when `revenueTracked` is `false`. At most 100 campaign rows are returned; `otherRows` says how many were left out.

## Privacy

Campaign data lives in ordinary analytics events and sessions, so the [privacy controls](privacy.md) apply unchanged: consent in every SDK, server-side scrubbing, the analytics retention period, export and erasure of a user.
