# Surveys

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
| 429    | `{ "error": "rate limit exceeded" }`   | The app is over its ingest limit: keep the outcome and [wait](README.md#throttling)                                 |

Queue outcomes offline like feedback, and retry network errors, 408, 429 and 5xx with backoff. Drop an outcome on any other 4xx. Each person sees a survey at most once: remember the IDs of completed and dismissed surveys on the device, so a survey is never offered again even before the server knows. The server also leaves out what the same `userId` or `anonymousId` (or the user it is linked to with `identify`) already completed or dismissed. `shown` alone doesn't exclude a survey.
