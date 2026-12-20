# Cohorts

English · [Español](cohorts.es.md) · [Privacy](privacy.md)

A cohort is a saved segment of an app's users, such as "iOS users on the Pro plan who bought at least twice in the last 30 days". Open **Users** in an app to see its cohorts under the user search, create one, preview it before saving, and browse its members. Click a member to open their timeline.

Cohorts are **dynamic**: Pulso stores only the definition and computes the members each time a cohort is read. Membership follows new events, retention settings and user erasure without any extra step, and a cohort never holds a copy of anyone's data.

## Definition

A cohort starts from the users with a session in the last `activeDays` days (1 to 365, 30 by default) and keeps those who match **all** or **any** of up to 10 conditions:

| Condition     | Operators                                                   | Matches users who…                                                                      |
| ------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `trait`       | `eq`, `neq`, `contains`, `gt`, `lt`, `exists`, `not_exists` | have an `identify` trait with that value. `gt` and `lt` compare numbers                 |
| `platform`    | `eq`, `neq`                                                 | had a session on that platform in the active window                                     |
| `app_version` | `eq`, `neq`                                                 | had a session on that app version in the active window                                  |
| `first_seen`  | `within`, `before`                                          | had their first session in the last N days (`within`) or earlier (`before`)             |
| `event`       | `did`, `did_not`                                            | tracked an event or screen at least `count` times in the last N days (`did_not`: fewer) |
| `revenue`     | `paid`, `not_paid`                                          | had a paid production purchase from RevenueCat in the last N days                       |

Negative operators (`neq`, `not_exists`, `did_not`, `not_paid`) include users with no data for the condition: a user without a `plan` trait matches `plan neq pro`. Traits come from `identify`, so anonymous users (`anon:<id>`) only match negative trait conditions. An `event` condition can also require one event property to equal a value (`where`).

```json
{
  "name": "Pro power buyers",
  "description": "Pro plan, bought at least twice this month",
  "definition": {
    "match": "all",
    "activeDays": 30,
    "conditions": [
      { "type": "trait", "key": "plan", "op": "eq", "value": "pro" },
      { "type": "event", "op": "did", "kind": "track", "name": "purchase", "count": 2, "days": 30 },
      { "type": "platform", "op": "eq", "value": "ios" }
    ]
  }
}
```

## API

All routes belong to one app and follow the dashboard's access rules: anyone who can read the app can list, view and preview cohorts; creating, editing and deleting needs the `write` permission (editors, admins, and API tokens with the `write` scope). An app outside the caller's reach answers 404.

| Method and path                                  | Permission | Returns                                                                      |
| ------------------------------------------------ | ---------- | ---------------------------------------------------------------------------- |
| `GET /api/apps/:appId/cohorts`                   | read       | Saved cohorts, by name                                                       |
| `GET /api/apps/:appId/cohorts/:cohortId`         | read       | One cohort                                                                   |
| `GET /api/apps/:appId/cohorts/:cohortId/members` | read       | Size, population and one page of members. Takes `limit` (1-100) and `cursor` |
| `POST /api/apps/:appId/cohorts/preview`          | read       | The same for an unsaved `{ "definition": …, "limit": 20 }`                   |
| `POST /api/apps/:appId/cohorts`                  | write      | The new cohort (201). 409 if the name is taken                               |
| `PUT /api/apps/:appId/cohorts/:cohortId`         | write      | The updated cohort                                                           |
| `DELETE /api/apps/:appId/cohorts/:cohortId`      | write      | 204                                                                          |

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/cohorts/$COHORT_ID/members?limit=100"
```

```json
{
  "size": 1668,
  "population": 50000,
  "members": [{ "userKey": "user-42", "firstSeen": 1765000000000, "lastSeen": 1766100000000, "sessions": 12 }],
  "nextCursor": "WzE3NjYxMDAwMDAwMDAsInVzZXItNDIiXQ",
  "computedAt": 1766150000000
}
```

Members come newest activity first. Pass `nextCursor` back as `cursor` to get the next page; it is `null` on the last one. An invalid definition answers 400 with `error: "Invalid cohort"` and a `detail` that names the first wrong field.

## Limits

- Up to 100 cohorts per app, 10 conditions per cohort, windows of 1 to 365 days and pages of up to 100 members.
- Each condition runs as one indexed query over its time window in that app, so computing a cohort costs about the same as one dashboard report. On a test database with 1 million events and 50,000 users, a five-condition cohort returns its size and first page in under half a second.
- Creating, changing and deleting cohorts is recorded in the [audit log](../SECURITY.md#audit-log-and-security-center) as `cohort.create`, `cohort.update` and `cohort.delete`, with the condition types but never the values you filter on.

## Privacy

A cohort definition can contain values you type, such as a trait value. Do not filter on personal data like emails; filter on plans, countries or other categories instead. Deleting a cohort deletes only its definition. Erasing a user removes them from every cohort at once, because membership is always computed from the data that is left.
