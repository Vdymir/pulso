# Tracking plan and typed events

Pulso keeps a shared tracking plan as a JSON registry and generates typed helpers for every SDK with
`protocol/events.mjs` (Node.js, no dependencies) from the Pulso checkout. The ingestion API still
accepts unregistered events; the plan gives compile-time safety and a single source of truth.

## 1. Design the plan with the user

Propose 5–15 events tied to the product's key questions (activation, core action, conversion,
retention). For each: name, when it fires (exact code location), properties. Prefer
`object_action` past tense: `signup_completed`, `workout_completed`, `paywall_viewed`.

Do not register events the SDKs already emit automatically: `session_start`/`session_end`,
`app_open`, `first_open`, `connectivity_changed` (Expo), `experiment_exposure`,
`subscription_status`, `subscription_changed`, `paywall_viewed`, `paywall_closed`,
`purchase_*`/`restore_*` (commerce wrappers), `campaign_open` (`trackCampaign`, see
[docs/attribution.md](../../../docs/attribution.md)), the autocapture events `app_installed`,
`app_updated`, `app_opened`, `app_backgrounded` and `element_clicked` (see
[docs/sdk.md](../../../docs/sdk.md#autocapture)), screen views and performance metrics.

## 2. Write the registry

```json
{
  "signup_completed": { "method": "string" },
  "workout_completed": { "minutes": "number", "with_coach": "boolean" },
  "purchase_completed": { "product": "string", "price": "number" },
  "demo_tap": {}
}
```

Rules enforced by the generator (it throws on violations):

- Event and property names: `^[a-z][a-z0-9_]{0,119}$` — lowercase ASCII letter first, then
  lowercase letters, digits or underscores, max 120 chars.
- Property types: `"string"`, `"number"`, `"boolean"` only. Every property is required.
- The top level and each event value must be JSON objects.

Never put PII in properties (emails, names, phone numbers, free text typed by users). Use opaque IDs.
Keep the file in the app repo, e.g. `analytics/events.json`.

## 3. Generate

```sh
# from the app repo; positional args: <registry> <output dir>
node "$PULSO_REPO/protocol/events.mjs" analytics/events.json analytics/generated
# CI: fail if generated files are stale
node "$PULSO_REPO/protocol/events.mjs" analytics/events.json analytics/generated --check
```

Without arguments it reads `protocol/events.json` and writes `examples/generated` relative to the
current directory (that is the Pulso repo's own plan). Generation (re)writes five files in the
output directory; copy or reference only the one for your platform:

| File              | Platform                                   | Usage                                                                                                               |
| ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `events.ts`       | JS / React / RN / Expo                     | `import { track_purchase_completed } from "./generated/events";` `track_purchase_completed(pulso, "premium", 9.99)` |
| `Events.swift`    | Swift (`public extension Pulso`)           | `await pulso.track_purchase_completed(p_product: "premium", p_price: 9.99)`                                         |
| `Events.kt`       | Android (`package dev.pulso.events`)       | `import dev.pulso.events.*` → `pulso.track_purchase_completed(p_product = "premium", p_price = 9.99)`               |
| `SharedEvents.kt` | KMP (`dev.pulso.shared.Pulso`)             | same call as Kotlin, props built with `buildJsonObject`                                                             |
| `events.dart`     | Flutter (`extension PulsoEvents on Pulso`) | `pulso.track_purchase_completed(p_product: 'premium', p_price: 9.99);`                                              |

Helper names are `track_<event>`; parameters get a `p_` prefix (avoids language keywords). Wire
names are unchanged. Events with no properties become `track_demo_tap()` (JS: `track_demo_tap(pulso)`).
Numbers are `Double`/`double` in native languages.

Alternative for TypeScript only — type the client itself:

```ts
import { createTypedPulso } from "@vdymirlabs/pulso";
type Events = { paywall_viewed: { source: "home" | "settings" } };
const pulso = createTypedPulso<Events>({ endpoint, publicKey });
pulso.track("paywall_viewed", { source: "home" }); // compile error on unknown names/props
```

## 4. Instrument and verify

Replace string-based `track(...)` calls for planned events with the generated helpers. After
running the app, open the dashboard **Live** tab (refreshes the latest 50 events every 3 s while
visible) and confirm each event name and its properties. **Events** shows per-event volume over time.

If the Pulso MCP tools are available, `pulso_validate_tracking_plan` validates the registry and
`pulso_generate_typed_events` produces the helpers without a local Pulso checkout.

Don't reuse reserved names for custom events: `campaign_open` and the autocapture events
`app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked`. Ingest keeps
only their listed props. Both the generator and the MCP tools print a warning for them; pass
`--strict` to the generator to fail instead.
