# Campaign attribution

[Español](attribution.es.md) · [Privacy](privacy.md)

Under **Analytics → Attribution** the dashboard shows which campaigns bring new users and sessions, and how many of them reach a conversion event. Pulso keeps only five campaign fields, the `utm_*` query parameters without their prefix: `source`, `medium`, `campaign`, `term` and `content`.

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

The server applies the same rules again and stores no other prop from `campaign_open`, so events sent by older SDKs or direct HTTP clients are cleaned too.

## Models

| Model            | Counts                                          | Attributed to                                                                                                                                          |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First user touch | Users whose first session started in the period | The first campaign of that first session. A user whose first session had no campaign stays unattributed, even if a later session came from a campaign. |
| Session          | Sessions that started in the period             | The first campaign reported in the session.                                                                                                            |

Anonymous activity follows the user after `identify`, so a campaign seen before sign-in counts for the signed-in user. With a conversion event, a session converts when the event happens in that session, and a new user converts when the event happens at or after their first session.

Unknown values are never dropped. A campaign without the grouped field appears as **Unknown source** (or medium, and so on), every source is shown exactly as sent, and sessions without a campaign appear as **Direct or unattributed**.

## API

Members and API tokens with the `read` permission for the app can read the report:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution?days=30&model=first_user&by=source&goal=purchase_completed"
```

| Parameter | Values                                            | Default      |
| --------- | ------------------------------------------------- | ------------ |
| `model`   | `first_user`, `session`                           | `first_user` |
| `by`      | `source`, `medium`, `campaign`, `term`, `content` | `source`     |
| `goal`    | Optional `track` event name, up to 120 characters | None         |
| `days`    | 1 to 365                                          | 30           |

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

## Privacy

Campaign data lives in ordinary analytics events and sessions, so the [privacy controls](privacy.md) apply unchanged: consent in every SDK, server-side scrubbing, the analytics retention period, export and erasure of a user.
