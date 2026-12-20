# Session timeline

[Español](sessions.es.md)

Under **Analytics → Users**, open a user and choose a session, either from **Recent sessions** or from any timeline row that carries a session. Pulso then shows everything that person's SDK sent with that session ID, in the order it happened: screens, tracked events, handled errors, crashes, performance samples and feedback. Errors and crashes link to their issue and feedback to the inbox.

Members and API tokens with the `read` permission can query the same data:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/users/$USER_ID/sessions?limit=30"
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/users/$USER_ID/sessions/$SESSION_ID?limit=500"
```

## What a session shows

| Item         | Source                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| Screen       | `screen` events, with their properties after server-side scrubbing.                                  |
| Event        | `track` events, with their properties after server-side scrubbing.                                   |
| Error, crash | Error reports sent with the session ID. `fatal: true` reports appear as crashes.                     |
| Performance  | `perf` samples with their value and unit.                                                            |
| Feedback     | Feedback sent with the session ID: kind and the first 120 characters. Never the email or screenshot. |

Items are sorted by time, and by source and ID within the same millisecond, so pages never overlap or skip. One page holds at most 1,000 items (500 by default). When there are more, the response carries `next: { ts, key }`: pass them back as `afterTs` and `afterKey` to read the following page. `counts` always covers the whole session.

## What a session never shows

- **Another person's activity.** Only rows stored under the user ID or one of its linked anonymous IDs count, the same set that erasure deletes. If someone else signs in without a new session, their rows stay in their own timeline. The stored session summary (`session`) follows whoever was signed in last, so after such a hand-over it is `null` and `window` describes the user's own span of the session.
- **Detached crashes.** SDKs report crashes from the previous run on the next launch without a session ID, on purpose. Pulso does not guess where they belong. `detachedCrashes` only counts this user's detached crashes whose time falls inside the session window, and the dashboard links to the Errors tab instead of placing them in the session. The `crashed` flag in the session list counts only crashes reported with the session ID.
- **Data that was not collected or no longer exists.** Analytics, crash and performance consent are separate switches in every SDK (performance also requires analytics), so a session only holds what the user allowed. Erasing a user, retention periods and deleting an app remove the rows the timeline reads, so they disappear from it at once.

The session list is built from the user's own rows, newest session first, at most 100 per request.
