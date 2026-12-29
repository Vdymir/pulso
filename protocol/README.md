# Pulso Protocol v1

The OpenAPI 3.1 document uses JSON syntax, a subset of YAML. Generate the standalone JSON Schemas with Node 22.18+ using `node protocol/generate.mjs`. The schemas describe client requests. Existing clients may omit the SDK descriptor. Event variants cover tracking, screens, sessions, identity, aliases, errors and performance. Performance events may carry W3C trace context (`traceId`, `spanId`, `parentSpanId`, `status`) so spans from one operation form a tree; see the changelog for reserved span names.

POST UTF-8 JSON over HTTPS with the public key in the key query parameter or x-pulso-key header. Use Unix milliseconds and stable, globally unique IDs across retries. Keep identity in the body. A batch contains up to 200 events and at most 1,000,000 bytes. Optional gzip uses gzip=1 and the same inflated limit. Invalid envelopes return 400. Inside a valid envelope the server validates each event independently. A 200 acknowledges the entire batch including rejected rows. Counts describe validation, not unique inserts. Retry network failures, 408, 429 and 5xx with backoff. Split oversized batches. Never retry accepted rows with fresh IDs.

Flags use a string context and optional etag in the body. Keep cached values scoped to that context. Feedback accepts a message that is nonempty after trimming. Screenshots have an 8,000,000 character limit. The feedback envelope limit is 10 MB. Use opaque IDs and clear cached identity on logout. RevenueCat amounts come from server webhooks only.

## Throttling

A server can limit how many events per minute each app stores. Over the limit, `/v1/ingest`, `/v1/feedback` and `/v1/surveys/responses` answer 429 with `{ "error": "rate limit exceeded" }` and `Retry-After`, a whole number of seconds from 1 to 3600. The server refuses the request before it reads the body, so nothing in it was stored.

Keep everything queued with the same IDs and send nothing to those three routes until that time passes, also when the queue fills up, on an explicit flush or when the app goes to the background. The pause lives in memory. Treat a 503 with `Retry-After` the same way. Cap longer waits at one hour, and with a missing or invalid header use your usual backoff. Clients that ignore `Retry-After` lose nothing by it, but keep asking a server that is already busy.

`/v1/flags` and `/v1/surveys` are never throttled, because an app must not change its behavior when its analytics are.

## Campaign attribution

Clients report where an app open came from with a `track` event named `campaign_open`. Its props may contain only `source`, `medium`, `campaign`, `term` and `content`, the `utm_*` query parameters without their prefix. Each value is a string, trimmed and cut to 100 characters. Drop values that contain `://`, `@`, `?`, `&` or `=`, and skip the event when source, medium and campaign are all missing. Never send the URL, referrer, click IDs or super properties with it. Send it only with analytics consent, in the current session, like any other `track` event. The server applies the same rules and stores nothing else from this event. Older servers store it as an ordinary event.

## App start

`app.start` is a root span that a client sends at most once, when the app calls `markAppReady`. Only cold starts are measured, so `type` is always `cold`. `source` says what the value counts from:

| `source`     | Counts from                                                                          | Sent by                            |
| ------------ | ------------------------------------------------------------------------------------ | ---------------------------------- |
| `process`    | The start of the process, before any app code ran                                    | iOS, macOS, tvOS, watchOS, Android |
| `sdk_init`   | The creation of the client, when the process start is unknown or would be misleading | Every client                       |
| `navigation` | The start of the page navigation                                                     | JavaScript in browsers             |
| `custom`     | The time the app passed                                                              | JavaScript                         |

With `process`, `beforeSdkMs` is the part of the value before the client was created: native launch, dynamic libraries, the JavaScript bundle or the Dart VM. Never compare values from different sources.

Clients must avoid false values:

- **One client per process.** Only the first client created in a process may use `process`. A reload that keeps the process (an over-the-air update, a hot restart, a second client) uses `sdk_init`.
- **iOS prewarming.** iOS may start the process long before the person opens the app (`ActivePrewarm=1` in the environment until launch finishes). Use `sdk_init`.
- **Background launches.** When the system starts the app for a push, a job or a location change, send no `app.start`, even if the person opens the app later. On iOS the task role tells it; on Android, the process importance when the client is created. `UIApplication.applicationState` does not help: it is `background` during a normal launch with scenes.
- **Three minutes at most.** Send nothing when a `process` or `sdk_init` value is higher or is not a finite number.

## Execution and deployment context

The optional `ctx` of an event says which version, build, OTA update, release, deployment and environment it ran on. See [deployment-context.md](deployment-context.md) for what each field means, and [release-registry.md](release-registry.md) for how CI registers what those IDs are. [release-comparison.md](release-comparison.md) defines how two of them are compared, and [release-recommendation.md](release-recommendation.md) what is recommended from that. [ota-policies.md](ota-policies.md) defines what Pulso may then do by itself, once approved. [issue-diagnostic.md](issue-diagnostic.md) describes an issue, [issue-fix.md](issue-fix.md) its fixes, and [issue-verification.md](issue-verification.md) whether they worked. [monitors.md](monitors.md) defines how backend services are checked, [service-incidents.md](service-incidents.md) their incidents, [incident-impact.md](incident-impact.md) their impact, and [probes.md](probes.md) how Pulso is watched.

## Reserved property diagnostics

The dashboard endpoint `GET /api/apps/:appId/sdk-health` includes `dropped_props` per SDK version and platform. It counts top-level properties removed by the autocapture and campaign filters on valid track events, including retries. A trimmed or shortened value still counts as retained. The counter starts at zero on upgrade and stores neither keys nor values. The client ingest response remains unchanged.

## Autocapture

**Reserved names.** Pulso filters properties on `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked` even when autocapture is off. This applies to manual `track` calls too. Only the documented fields survive. If you use these names for custom events, rename them before upgrading and update any funnels and survey triggers that use them. A screen with the same name is unaffected.

SDKs can record screens, app lifecycle and web clicks without manual calls. Autocapture is opt-in and off by default; without it, clients send exactly what they sent before. Every autocaptured event is analytics: it needs analytics consent and follows sampling, `beforeSend` and session rules like a manual `track` or `screen`. The wire format does not change.

- **Screens** are ordinary `screen` events, named like manual ones, with no extra props. The client's screen exclusions and normalization apply, and a screen with the same name as the previous one is skipped.
  - In browsers the name is `location.pathname`, recorded on load, `history.pushState`, `history.replaceState` and `popstate` when the path changes. Query and hash are never sent. Before the app's own normalization, a path segment becomes `:id` when it is numeric, a UUID, hexadecimal of 16 or more characters, or contains `@`.
  - On iOS the name is the class of the view controller that appeared, without module or generic arguments. Container controllers (navigation, tab bar, page, split), `UIHostingController` and other UIKit or private classes are skipped, so SwiftUI apps keep manual screens.
  - On Android it is the `simpleName` of the resumed activity. Flutter keeps recording screens with its navigator observer. React Native has no automatic screens.
- **Lifecycle** events are reserved `track` events, sent only where an app lifecycle exists (native SDKs, Flutter, Kotlin Multiplatform and React Native), never on the web:

  | Name               | Props                                                  |
  | ------------------ | ------------------------------------------------------ |
  | `app_installed`    | `version`, `build`                                     |
  | `app_updated`      | `version`, `build`, `previousVersion`, `previousBuild` |
  | `app_opened`       | `fromBackground` (boolean)                             |
  | `app_backgrounded` | none                                                   |

  `app_opened` has `fromBackground: false` on a cold start and `true` on each return to the foreground. With lifecycle autocapture on, the SDK also runs its own background handling. Once per launch the client compares the stored version and build with the current ones: with no stored value and no earlier Pulso state on the device (such as an anonymous ID) it sends `app_installed`; with no stored value but earlier state it sends nothing, so turning autocapture on or upgrading the SDK never reports false installs; with a different value it sends `app_updated`. It then stores the current value. Detection is skipped when the app version is unknown, and an install or update is sent before the first `app_opened`.

- **Clicks** are reserved `track` events named `element_clicked`, sent only by the JavaScript SDK in browsers. One capturing `click` listener on the document reports the closest `a`, `button`, `input[type=button|submit|reset]`, `[role=button]` or `[data-pulso]` ancestor of the target, and skips anything inside `[data-pulso-ignore]`. Props are only `tag` (lowercase tag name), `name` (the `data-pulso` value), `id` (the element ID) and `route` (the current screen name, normalized like automatic screens). Never send text content, `href`, input values, classes or other attributes.

String props of these reserved events are trimmed and cut to 100 characters, and a value that contains `@` or `://` is dropped. `fromBackground` is a boolean. Never send other props, super properties or URLs with them. The server applies the same rules, keeps only the listed props with the listed types and stores nothing else from these events. Older servers store them as ordinary events.

[reserved.mjs](reserved.mjs) lists every reserved `track` event (`campaign_open` and the autocapture events above) with the props and types ingest keeps, and exports `isReservedEvent(name)`. `bun protocol/events.mjs` and the MCP plan tools use it to warn when a tracking plan declares a reserved event, a prop ingest drops or an incompatible type; `--strict` makes the generator fail on those warnings.

## Native stack frames

Error events keep `stack` as free text, so existing clients stay valid. Native SDKs format frames so the server can symbolicate them with the debug files of the exact build ([docs/symbolication.md](../docs/symbolication.md)):

- **Apple** (MetricKit crashes and hangs): one frame per line, innermost first, as `at <image> + 0x<offset> {<UUID>}`. `<image>` is the binary name, `<offset>` the hexadecimal distance from the start of the image's `__TEXT` segment (MetricKit's `offsetIntoBinaryTextSegment`) and `<UUID>` the image's Mach-O UUID in its usual 8-4-4-4-12 form. Every frame after the first of a block is read as a return address. Other lines, such as a heading, pass through unchanged.
- **Android** (JVM crashes and ANR traces): Java stack trace text, `at <class>.<method>(<file>:<line>)`. Send `ctx.appVersion` and `ctx.buildNumber`; R8 mappings are matched by both.
- **Android native libraries** (NDK): one frame per line, innermost first, as `at <library> + 0x<offset> {<build ID>}`, optionally followed by ` (<function>+<offset>)`. `<library>` is the file name without its path, `<offset>` the hexadecimal program counter relative to the library's load address (a tombstone's `rel_pc`, already adjusted for return addresses, so it is looked up as sent) and `<build ID>` the library's GNU build ID in lowercase hexadecimal. A frame whose mapping has no build ID, such as JIT code, omits ` {<build ID>}`. Android SDKs send the crashing thread of a native crash's tombstone (Android 12+) this way, as an `AndroidNativeCrash` error whose message holds the signal, its code, the cause and at most 300 characters of the abort message, and never registers, memory or other threads.
- **Flutter** (Dart): the `StackTrace` text as Dart prints it. Builds with `--split-debug-info` print a non-symbolic trace with a `build_id: '<build ID>'` line and frames as `#NN abs <address> virt <address> …`; the `virt` address is matched with the `.symbols` file of that build ID and read as a return address.

```text
MetricKitCrash: EXC_BAD_ACCESS (SIGSEGV)
  at MyApp + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}
  at libdyld.dylib + 0x1a2c {0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9}
```

```text
NativeCrash: SIGSEGV (SEGV_MAPERR)
  at libcheckout.so + 0x604 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (charge+12)
  at libc.so + 0x5c1e4 {a3c1f2e0d4b5968778695a4b3c2d1e0f}
```

## Surveys

Surveys are headless: the server delivers survey definitions and records outcomes, and the app draws the UI. Clients use two endpoints with the public key, like the others. Both accept `application/json` or `text/plain` bodies and allow any origin. Fetch, trigger and send nothing without analytics consent, and never attach survey answers to error reports. See [docs/surveys.md](../docs/surveys.md) for the dashboard side.

`POST /v1/surveys` takes `{ platform, appVersion?, userId?, anonymousId? }` ([schema](schemas/surveys.json)) and returns `{ "surveys": [...] }`. Each survey has `id`, `name`, `questions` and `trigger`, the event name that should open it, or `null` when the app may show it at any time. The list holds only active surveys that match the platform (compared without case) and the minimum app version, whose sample includes this identity, and that this identity hasn't completed or dismissed. A survey with a minimum version is never offered to a client that sends no `appVersion`. The sample bucket is stable: the SHA-256 of `<surveyId>:<userId ?? anonymousId>`, its first four bytes read as a big-endian unsigned integer, modulo 100, must be below the survey's `sample` (1 to 100). A client without `userId` or `anonymousId` only receives surveys with a sample of 100. An invalid body returns 422.

A question has `id` (`[a-z0-9_-]{1,40}`, unique in the survey), `type`, `prompt` (1 to 300 characters) and `required`. `single` and `multiple` questions add `choices` (2 to 10 unique strings of up to 100 characters). `rating` and `nps` questions may add `lowLabel` and `highLabel` (up to 60 characters) for the ends of the scale. Show the questions in the order received. Questions never change once a survey is delivered, so a client may cache a survey until it records an outcome.

```json
{
  "surveys": [
    {
      "id": "Hq3v0YyQ2s1k",
      "name": "Checkout feedback",
      "trigger": "checkout_completed",
      "questions": [
        {
          "type": "nps",
          "id": "nps",
          "prompt": "How likely are you to recommend us?",
          "required": true,
          "lowLabel": "Not likely",
          "highLabel": "Very likely"
        },
        { "type": "multiple", "id": "uses", "prompt": "What do you use?", "required": false, "choices": ["Charts", "Alerts"] },
        { "type": "text", "id": "why", "prompt": "Anything else?", "required": false }
      ]
    }
  ]
}
```

`POST /v1/surveys/responses` records one outcome per request: `{ id, surveyId, kind, ts, answers?, userId?, anonymousId?, sessionId?, platform, appVersion? }` ([schema](schemas/surveyResponse.json)). `id` is a client UUID that stays the same across retries: the server stores each ID once and answers a repeated one with the same 200. `kind` is `shown` when the app displays the survey, `dismissed` when the person closes it without finishing, and `completed` when they submit it. Only `completed` carries `answers`, an object keyed by question ID. The server checks them against the survey: `rating` is an integer from 1 to 5, `nps` an integer from 0 to 10, `single` one of the choices, `multiple` a non-empty array of distinct choices, and `text` a string of 1 to 2000 characters after trimming (stored trimmed). Every required question must be answered, optional ones may be left out, and unknown question IDs are rejected. Like events, `ts` is kept within the last 30 days and the next hour.

| Status | Body                                   | Meaning                                                                                                             |
| ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 200    | `{ "accepted": true }`                 | Stored, or already stored with this `id`                                                                            |
| 401    | `{ "error": "invalid key" }`           | Wrong public key                                                                                                    |
| 404    | `{ "error": "unknown survey" }`        | The survey was deleted, never existed or is still a draft. Stopped surveys keep accepting outcomes from late queues |
| 413    | `{ "error": "payload too large" }`     | The body is over 100,000 bytes                                                                                      |
| 422    | `{ "error": "…", "detail": "why: …" }` | Invalid body (`Invalid survey response`) or answers that don't match the questions (`Invalid answers`)              |
| 429    | `{ "error": "rate limit exceeded" }`   | The app is over its ingest limit: keep the outcome and [wait](#throttling)                                          |

Queue outcomes offline like feedback, and retry network errors, 408, 429 and 5xx with backoff. Drop an outcome on any other 4xx. Each person sees a survey at most once: remember the IDs of completed and dismissed surveys on the device, so a survey is never offered again even before the server knows. The server also leaves out what the same `userId` or `anonymousId` (or the user it is linked to with `identify`) already completed or dismissed. `shown` alone doesn't exclude a survey.

## Tracking plans

A tracking plan maps custom `track` event names to their props and prop types: `{ "<event>": { "<prop>": "string" | "number" | "boolean" } }`, as in [events.json](events.json). Event and prop names match `^[a-z][a-z0-9_]{0,119}$`. `protocol/events.mjs` generates typed helpers for every SDK from it ([docs/platforms.md](../docs/platforms.md#share-a-tracking-plan)). The plan does not change the wire format, and the ingestion API still accepts unplanned events. The schema is [trackingPlan.json](schemas/trackingPlan.json); Pulso servers accept plans of up to 200 events with up to 50 props each.

Servers compare a plan with stored events through the read-only admin route `POST /api/apps/:appId/plan-check`, which needs read access to the app ([docs/tracking-plan.md](../docs/tracking-plan.md)). Its body, `{ plan, days? }` with `days` from 1 to 90 (default 30), follows [planCheck.json](schemas/planCheck.json). The answer has counts and names only, never prop values or identities: planned events never stored in the window, unplanned `track` events, and missing, unplanned or mistyped props on at most the 1,000 newest events of each planned event. The reserved `campaign_open` and autocapture events are never reported as unplanned, and neither are the props ingest keeps for them.

## Expo OTA updates

Pulso also implements the server side of Expo Updates v1, for the stock `expo-updates` client. It is independent of the SDKs, their public keys and consent. See [ota.md](ota.md).
