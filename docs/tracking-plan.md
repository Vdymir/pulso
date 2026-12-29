# Tracking plan checks

English · [Español](tracking-plan.es.md) · [Platform SDKs and typed events](platforms.md#share-a-tracking-plan)

A tracking plan lists the custom events your app sends and the props of each one, in the [events.json](../protocol/events.json) format that also generates typed helpers for every SDK. The server can compare a plan with the `track` events it stored for an app, so you can see what drifted before you trust a chart: planned events that never arrived, events nobody planned, and props that are missing, unplanned or of another type.

The check is read-only. It reads stored events, returns counts and names only, never prop values, user IDs or session IDs, and stores nothing.

## Request

`POST /api/apps/:appId/plan-check` with a bearer token or a signed-in session that can read the app. An API token needs the `read` scope; a browser session also sends the `x-requested-with: pulso` header, like other dashboard requests.

```sh
curl -X POST "https://example.invalid/api/apps/$APP_ID/plan-check" \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -H "content-type: application/json" \
  -d '{"plan": {"purchase_completed": {"product": "string", "price": "number"}, "trial_started": {"annual": "boolean"}}, "days": 7}'
```

| Field  | Type    | Rules                                                                                           |
| ------ | ------- | ----------------------------------------------------------------------------------------------- |
| `plan` | object  | Required. 1 to 200 events in the `events.json` format, each with up to 50 props                 |
| `days` | integer | Optional, 1 to 90, default 30. The last `days` UTC days, today included, up to the current time |

Event and prop names start with a lowercase ASCII letter and contain only lowercase letters, digits and underscores, up to 120 characters. Prop types are `string`, `number` or `boolean`. These are the rules of `bun protocol/events.mjs`, so any plan that generates helpers within the size limits can be checked. The body is at most 256,000 bytes. The JSON Schemas are [trackingPlan.json](../protocol/schemas/trackingPlan.json) and [planCheck.json](../protocol/schemas/planCheck.json).

## From the CLI

[`pulso`](../packages/cli/README.md) makes the same request and prints the JSON answer. It needs a token with the `read` scope in `PULSO_API_TOKEN`:

```sh
pulso plan check --endpoint https://example.invalid --app APP_ID --file protocol/events.json --days 30 --strict
```

When the server rejects the plan, stderr has its reason. It exits with 0 on success, 1 for input or server errors and, with `--strict`, 2 for missing events, property differences or unexpected events. A missing event may just be infrequent.

## Response

```json
{
  "range": { "from": 1781049600000, "to": 1781611200000, "days": 7 },
  "limits": { "sampleSize": 1000, "unexpectedEvents": 50, "extraProps": 20 },
  "summary": { "plannedEvents": 2, "seenEvents": 1, "missingEvents": 1, "driftEvents": 1, "unexpectedEvents": 1 },
  "events": [
    {
      "name": "purchase_completed",
      "status": "drift",
      "count": 6,
      "sampled": 6,
      "missingProps": [{ "prop": "price", "events": 1 }],
      "typeMismatches": [{ "prop": "price", "expected": "number", "actual": "string", "events": 1 }],
      "extraProps": { "props": [{ "prop": "currency", "events": 2 }], "omitted": 0 }
    },
    {
      "name": "trial_started",
      "status": "missing",
      "count": 0,
      "sampled": 0,
      "missingProps": [],
      "typeMismatches": [],
      "extraProps": { "props": [], "omitted": 0 }
    }
  ],
  "unexpected": { "events": [{ "name": "purchase_complete", "count": 12 }], "omitted": 0 }
}
```

- `range` is the window in Unix milliseconds: `from` is the start of the first UTC day and `to` the current time.
- `events` follows the order of the plan. `status` is `missing` when no event with that name was stored in the window, `drift` when some prop is missing, unplanned or of another type, and `ok` otherwise. `count` counts every stored event with that name in the window.
- Props are checked on the `sampled` most recent events, at most `limits.sampleSize` (1,000). `missingProps` counts sampled events without the prop. `typeMismatches` counts sampled events whose value had another JSON type: `string`, `number`, `boolean`, `null`, `object` or `array`. `extraProps` lists unplanned props, most frequent first.
- `unexpected` lists stored `track` events outside the plan, most frequent first, with their counts in the window. Reserved events that SDKs send on their own are never unexpected: `campaign_open` and the autocapture events `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked`. A plan may still list them.
- Lists are capped: at most `limits.unexpectedEvents` (50) unexpected events and `limits.extraProps` (20) unplanned props per event. Names longer than 120 characters or containing `@` or `://` are never listed, because they may carry personal data. `omitted` counts the names left out for either reason, and `summary.unexpectedEvents` includes them.
- Only `track` events count. Screens, sessions, errors, performance events and other apps are left out.

Stored props are those the server kept: [privacy settings](privacy.md) may mask values before storage, which keeps their type, and reserved autocapture events keep only their listed props. When a plan lists a reserved event, its listed props are never unplanned: the SDKs send them, and some use camelCase names such as `fromBackground` or `previousVersion` that plan names cannot express. Planned props of a reserved event are still checked for missing values and types.

| Status | Meaning                                                                |
| ------ | ---------------------------------------------------------------------- |
| 200    | Comparison above                                                       |
| 400    | `{ "error": "Invalid tracking plan", "detail": "<path>: <message>" }`  |
| 401    | Missing or invalid credentials                                         |
| 403    | The token or member cannot read apps, or a session sent no CSRF header |
| 404    | The app does not exist or is outside the token's apps                  |
| 413    | The body is larger than 256,000 bytes                                  |

## Cost

Each planned event costs one indexed count and one read of at most 1,000 recent events, and unexpected events come from one grouped query over the window. A plan of 200 events reads at most 200,000 rows of props.
