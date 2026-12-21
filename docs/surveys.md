# Surveys

English · [Español](surveys.es.md) · [Privacy](privacy.md) · [Protocol](../protocol/README.md#surveys)

Surveys ask your users a few short questions inside your app, such as "How likely are you to recommend us?" after a purchase. They are **headless**: Pulso stores the survey, decides who receives it and records the answers, and your app draws it with its own components, so it always matches your design. React apps on the web can also use the optional [ready-to-use survey UI](survey-ui-react.md).

## Concepts

A survey has a name, 1 to 10 questions, targeting and a status.

| Question type | Answer                          | Options                                  |
| ------------- | ------------------------------- | ---------------------------------------- |
| `rating`      | A whole number from 1 to 5      | `lowLabel` and `highLabel` for the scale |
| `nps`         | A whole number from 0 to 10     | `lowLabel` and `highLabel` for the scale |
| `single`      | One of the choices              | `choices`: 2 to 10 unique texts          |
| `multiple`    | One or more of the choices      | `choices`: 2 to 10 unique texts          |
| `text`        | Free text, 1 to 2000 characters |                                          |

Every question has a stable ID (`[a-z0-9_-]`, up to 40 characters), a prompt of up to 300 characters and a `required` switch. Answers are stored by question ID.

**Targeting** decides who receives a survey:

- **Trigger event**: the app shows the survey right after it tracks this event, such as `checkout_completed`. Without one, the app may show it at any time.
- **Platforms**: only these platforms, such as `ios` and `android`. Empty means all.
- **Minimum app version**: only this version or later, such as `2.1.0`. Clients that don't report a version don't receive it.
- **Sample**: the share of users who receive it, from 1 to 100%. Each user's bucket is stable for a survey, so the same people stay in the sample when you open the app again.

**Status**: a survey starts as a **draft**, which no app receives. **Start** makes it **active**, so apps receive it. **Stop** ends delivery but keeps accepting answers that are still queued on devices that were offline. You can start a stopped survey again. Questions can only change while the survey is a draft, because apps may already have it. Name and targeting can change at any time.

Each person sees a survey at most once. The SDK remembers which surveys were completed or dismissed on the device, and the server leaves out surveys that the same user ID or anonymous ID already completed or dismissed. A survey that was only shown is offered again, for example when the app closed before the person answered.

## Dashboard

Open **Surveys** in an app, under **Quality**.

1. Select **New survey**, give it a name and add questions. Choose each question's type, ID and text, list the choices one per line, and mark the ones that must be answered. **Move up** and **Move down** set the order.
2. Under **Who sees it**, set the trigger event, platforms, minimum version and sample.
3. Save. The survey is a draft until you select **Start**.
4. The survey page shows how many times it was shown, completed and dismissed, and the completion rate (completed ÷ shown). Each question shows its results:
   - **Rating**: how many people picked each value, and the average.
   - **NPS**: the score (% promoters minus % detractors, from −100 to 100), promoters (9–10), passives (7–8), detractors (0–6) and the distribution.
   - **Single and multiple choice**: how many people picked each choice. With multiple choice, one person can pick several.
   - **Text**: the latest answers with their date, platform and version. **Load more** shows older ones.
5. **Stop** when you have enough answers. **Delete** removes the survey and all its answers.

Viewers can see surveys and results. Editors and admins can also create, change, start, stop and delete them.

## API

All admin routes belong to one app and follow the dashboard's access rules: reading needs the `read` permission, and changes need `write` (editors, admins and API tokens with the `write` scope). An app outside the caller's reach answers 404.

| Method and path                                              | Permission | Returns                                                                                    |
| ------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------ |
| `GET /api/apps/:appId/surveys`                               | read       | `{ "surveys": [...] }`, newest first, each with `counts` of shown, dismissed and completed |
| `GET /api/apps/:appId/surveys/:surveyId`                     | read       | One survey                                                                                 |
| `GET /api/apps/:appId/surveys/:surveyId/results`             | read       | Outcome counts, completion rate and per-question results                                   |
| `GET /api/apps/:appId/surveys/:surveyId/answers/:questionId` | read       | One page of a text question's answers, newest first. Takes `limit` (1-100) and `cursor`    |
| `POST /api/apps/:appId/surveys`                              | write      | The new draft (201). 409 when the app already has 100 surveys                              |
| `PUT /api/apps/:appId/surveys/:surveyId`                     | write      | The updated survey. 409 if the questions change after the survey left draft                |
| `POST /api/apps/:appId/surveys/:surveyId/start`              | write      | The active survey. 409 if it is already active                                             |
| `POST /api/apps/:appId/surveys/:surveyId/stop`               | write      | The stopped survey. 409 unless it is active                                                |
| `DELETE /api/apps/:appId/surveys/:surveyId`                  | write      | 204. Deletes the survey and its answers                                                    |

`POST` and `PUT` take the whole definition. Targeting fields that you leave out get their defaults (`null` and a sample of 100), and so does `required` (`false`):

```sh
curl -X POST "https://pulso.example.invalid/api/apps/$APP_ID/surveys" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d '{
    "name": "Checkout feedback",
    "questions": [
      { "id": "nps", "type": "nps", "prompt": "How likely are you to recommend us?", "required": true },
      { "id": "uses", "type": "multiple", "prompt": "What do you use?", "choices": ["Charts", "Alerts", "Flags"] },
      { "id": "why", "type": "text", "prompt": "Anything else?" }
    ],
    "targeting": { "event": "checkout_completed", "platforms": ["ios", "android"], "minAppVersion": "2.1.0", "sample": 50 }
  }'
```

An invalid definition answers 400 with `error: "Invalid survey"` and a `detail` that names the first wrong field, such as `questions.1.choices: choices must be unique`. A field that doesn't apply to the question type, such as `choices` on a rating, is an error.

```json
{
  "survey": { "id": "Hq3v0YyQ2s1k", "name": "Checkout feedback", "status": "active", "...": "..." },
  "shown": 120,
  "dismissed": 30,
  "completed": 60,
  "completionRate": 0.5,
  "questions": [
    {
      "id": "nps",
      "type": "nps",
      "prompt": "How likely are you to recommend us?",
      "answered": 60,
      "distribution": [{ "value": 0, "count": 2 }, "…", { "value": 10, "count": 21 }],
      "promoters": 33,
      "passives": 15,
      "detractors": 12,
      "score": 35
    },
    {
      "id": "why",
      "type": "text",
      "prompt": "Anything else?",
      "answered": 18,
      "answers": {
        "items": [{ "id": "…", "text": "Faster charts", "ts": 1766000000000, "platform": "ios", "appVersion": "2.1.0" }],
        "nextCursor": "1765990000000.5f0c…"
      }
    }
  ],
  "computedAt": 1766150000000
}
```

Rating results add `distribution` (1 to 5) and `average` (two decimals); choice questions add `choices` with a `count` each. Pass a text question's `nextCursor` as `cursor` to `…/answers/:questionId` for the next page; it is `null` on the last one.

Apps use two public endpoints with the app's public key: `POST /v1/surveys` to get the surveys they may show, and `POST /v1/surveys/responses` to record each `shown`, `dismissed` or `completed` outcome. [Protocol v1](../protocol/README.md#surveys) describes both, with their status codes, retry rules and sampling.

## SDKs

Every SDK has the same calls, and your app draws the survey with its own components:

On Android with Jetpack Compose you can also use the optional ready-to-use UI in [`pulso-compose`](survey-ui-compose.md).

| Step                                      | JavaScript and React                         | Swift                                                                           | Kotlin (Android)                                | Kotlin Multiplatform                           | Flutter                                       |
| ----------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| Surveys this person may see now           | `await pulso.surveys()`                      | `await client.surveys()`                                                        | `client.surveys().get()`                        | `pulso.surveys()`                              | `await client.surveys()`                      |
| Open a survey when its trigger is tracked | `pulso.onSurvey(fn)` returns a stop function | `await client.onSurvey { … }` returns a token for `removeSurveyListener(token)` | `client.onSurvey { … }` returns a stop function | `pulso.onSurvey { … }` returns a stop function | `client.onSurvey(fn)` returns a stop function |
| The survey is on screen                   | `surveyShown(id)`                            | `surveyShown(id)`                                                               | `surveyShown(id)`                               | `surveyShown(id)`                              | `surveyShown(id)`                             |
| The person closed it                      | `dismissSurvey(id)`                          | `dismissSurvey(id)`                                                             | `dismissSurvey(id)`                             | `dismissSurvey(id)`                            | `dismissSurvey(id)`                           |
| The person submitted it                   | `completeSurvey(id, answers)`                | `completeSurvey(id, answers:)`                                                  | `completeSurvey(id, answers)`                   | `completeSurvey(id, answers)`                  | `completeSurvey(id, answers)`                 |
| Outcomes not sent yet                     | `pendingSurveyResponses()`                   | `pendingSurveyResponses`                                                        | `pendingSurveyResponses().get()`                | `pendingSurveyResponses`                       | `pendingSurveyResponses`                      |

A survey has `id`, `name`, `trigger` (the event that opens it, or null) and `questions`. Each question has `id`, `type` (`rating`, `nps`, `single`, `multiple` or `text`), `prompt`, `required`, `choices` for `single` and `multiple`, and optional `lowLabel` and `highLabel` for the scale. Answers are keyed by question ID:

| Question type    | JavaScript and Flutter | Swift (`PulsoSurveyAnswer`) | Kotlin and KMP |
| ---------------- | ---------------------- | --------------------------- | -------------- |
| `rating`, `nps`  | whole number           | `.number(9)`                | `Int`          |
| `single`, `text` | string                 | `.text("Fast")`             | `String`       |
| `multiple`       | list of choices        | `.choices(["Charts"])`      | `List<String>` |

Leave out optional questions the person skipped. The server checks the answers and refuses the outcome if they don't match the questions.

```ts
// JavaScript (web, React Native, Node)
const stop = pulso.onSurvey((survey) => openSurveySheet(survey)); // after track("checkout_completed")
pulso.surveyShown(survey.id);
await pulso.completeSurvey(survey.id, { nps: 9, uses: ["Charts"], why: "Faster charts" }); // "sent" | "queued" | "dropped" | "ignored"
pulso.dismissSurvey(survey.id);
const surveys = await pulso.surveys(); // also the surveys without a trigger
```

```tsx
// React: one useSurvey() in the component that draws surveys
import { useSurvey } from "@vdymirlabs/pulso/react";

function SurveySheet() {
  const { survey, shown, dismiss, complete } = useSurvey();
  useEffect(() => {
    if (survey) shown();
  }, [survey, shown]);
  if (!survey) return null;
  return <MySurveyForm survey={survey} onClose={dismiss} onSubmit={(answers) => complete(answers)} />;
}
```

```swift
// Swift: listeners run on the client actor, so hop to the main actor for UI work
let token = await client.onSurvey { survey in Task { @MainActor in model.survey = survey } }
await client.surveyShown(survey.id)
await client.completeSurvey(survey.id, answers: ["nps": .number(9), "uses": .choices(["Charts"]), "why": .text("Faster charts")])
await client.dismissSurvey(survey.id)
let surveys = await client.surveys()
await client.removeSurveyListener(token)
```

```kotlin
// Android: the listener runs on the SDK's worker thread, and get() blocks, so call it off the main thread
val stop = client.onSurvey { survey -> mainHandler.post { showSurvey(survey) } }
client.surveyShown(survey.id)
client.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Faster charts"))
client.dismissSurvey(survey.id)
val surveys = client.surveys().get()
```

```kotlin
// Kotlin Multiplatform: blocking calls, like flush(); run them on a background worker
val stop = pulso.onSurvey { survey -> showSurvey(survey) }
pulso.surveyShown(survey.id)
pulso.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Faster charts"))
pulso.dismissSurvey(survey.id)
val surveys = pulso.surveys()
```

Flutter apps can use the [optional survey form](survey-ui-flutter.md) or build their own with these calls.

```dart
// Flutter
final stop = client.onSurvey((survey) => showSurvey(survey));
await client.surveyShown(survey.id);
await client.completeSurvey(survey.id, {'nps': 9, 'uses': ['Charts'], 'why': 'Faster charts'});
await client.dismissSurvey(survey.id);
final surveys = await client.surveys();
```

On SwiftUI you can also use the optional ready-to-use form instead of drawing your own: see [Survey UI for SwiftUI](survey-ui-swift.md).

How the SDKs behave:

- **Consent.** Surveys follow analytics consent. Without it, or on a disabled or closed client, `surveys()` is empty, listeners never fire, outcomes are ignored and nothing is sent.
- **Fetching.** The list is kept in memory and fetched again when it is older than the flag refresh interval (five minutes by default), with one request at a time. A network error keeps the previous list. `identify` and `reset` drop it, so the next read asks for the new person.
- **Triggers.** When `track` records an event, including the ones an SDK tracks by itself such as `app_open`, the first matching survey that wasn't completed or dismissed opens through `onSurvey`, at most once per survey while the app runs. `track` never waits for it: if the list is missing or old, the SDK fetches it first and then calls the listeners. Fetching for triggers starts once a listener is registered. Surveys without a trigger never open by themselves; show them from `surveys()` when it suits your app. Kotlin Multiplatform has no scheduler of its own: with a fresh list the listener fires at the end of `track()`, otherwise at the next `flush()` or `surveys()` call.
- **Outcomes.** Each outcome is saved on the device first, like feedback, so it survives restarts and is sent in order. Network errors, 408, 429 and 5xx are retried with the same ID; any other 4xx drops the outcome. JavaScript returns `"sent"`, `"queued"`, `"dropped"` or `"ignored"`; Kotlin and KMP return `true` once everything queued was sent, like feedback; Swift and Flutter wait for one delivery attempt.
- **Once per person.** `completeSurvey` and `dismissSurvey` remember the survey on the device right away, so it is never offered again, even offline. `surveyShown` doesn't. `reset()` forgets them for the next person, and keeps the outcomes still waiting to be sent.
- **Newer servers.** A question of a type the SDK doesn't know is left out, and the whole survey when that question is required or no question is left.

## Privacy

- Surveys follow **analytics consent**. Without it an app doesn't fetch surveys, show them or send answers.
- Answers are stored with the user ID or anonymous ID, session, platform and app version that the app sent. Text answers are stored as typed, like feedback messages, so ask people not to include personal data.
- Survey answers are part of the per-user [export and erasure](privacy.md#access-portability-and-erasure-requests), and the app's analytics retention period (`analyticsDays`) deletes them like events.
- Answers are never attached to error reports.
- Results show text answers with their date, platform and version, never the user ID.
- Creating, changing, starting, stopping and deleting surveys is recorded in the [audit log](../SECURITY.md#audit-log-and-security-center) as `survey.create`, `survey.update`, `survey.start`, `survey.stop` and `survey.delete`, with the name, status and number of questions but never the questions or answers.

## Limits

- Up to 100 surveys per app, 10 questions per survey and 10 choices per question.
- Delivery runs on every app start with three indexed lookups (the app's active surveys, the identity's linked user and the surveys this identity already answered or dismissed), so its cost doesn't grow with the number of answers. Results read the survey's completed answers once.
