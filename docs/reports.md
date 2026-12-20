# Saved reports

English · [Español](reports.es.md) · [Privacy](privacy.md)

Saved reports are dashboards you build yourself for one app. Each report has a name, a date range, optional filters and up to 12 widgets in the order you choose. Open **Reports** in an app to list, create and reopen them.

## Widgets

| Widget      | Shows                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| Number      | One metric for the range, compared with the period of the same length right before it    |
| Daily trend | One metric per UTC day                                                                   |
| Top events  | The most frequent events or screens, with how many users sent them (up to 20 rows)       |
| Breakdown   | Sessions, active users or crash-free sessions by platform or app version (up to 20 rows) |
| Top issues  | The issues with the most errors in the range, optionally crashes only (up to 20 rows)    |

Number and Daily trend widgets measure active users, sessions, crash-free sessions, events, errors or crashes. The events metric counts tracked events and screens, or only one event when you name it. Days without sessions have no crash-free rate, rather than a perfect one.

Select **Edit report** to rename the report, add, edit, move or remove widgets, then **Save report**. Changes are not saved until you do, and **Discard changes** returns to the saved version.

## Date ranges and filters

A report uses either the last 1 to 365 days, which moves with the calendar, or fixed dates spanning at most 366 days. Days are UTC, and a range never extends past the current time.

Filters narrow every widget to some platforms (up to 10) or app versions (up to 20). The filter lists suggest values seen in the last 90 days.

## Who can see and change a report

| Visibility | Who sees it                                  | Who can edit it                              | Who can delete it                                  |
| ---------- | -------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| Private    | Only the person or API token that created it | Its creator, with the write permission       | Its creator                                        |
| Shared     | Everyone who can read the app                | Anyone with the write permission for the app | Its creator, or someone with the manage permission |

Only the creator can change a report's visibility. Someone else's private report is invisible to everyone else, including administrators, and the API answers 404 for it. Viewers can open shared reports and try other dates and filters, but cannot save them. When an administrator removes a member, that member's private reports are deleted and their shared reports stay.

Every report has a revision number. Saving sends the revision you opened, and if someone saved the report in the meantime Pulso refuses with 409 instead of overwriting their work. Reload the report and apply your changes again.

Creating, updating and deleting a report is recorded in the [audit log](../SECURITY.md) as `report.create`, `report.update` and `report.delete`, with the report name, visibility and number of widgets. Removing a member records how many private reports went with them.

## Limits

Running a report only reads data, and every query is bounded:

- An app holds up to 100 reports and a report up to 12 widgets.
- Every query filters by app and by a time range of at most 366 days on indexed columns. Top lists return at most 20 rows.
- One run has a 3-second budget. Widgets left after that come back as not computed, and the dashboard asks you to narrow the range or remove widgets.

## API

All routes need a dashboard session or a bearer token with access to the app. `GET` routes and `preview` need the read permission, the others need write.

| Method and path                               | Does                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /api/apps/:appId/reports`                | Lists the reports you can see                                            |
| `POST /api/apps/:appId/reports`               | Creates a report (201)                                                   |
| `GET /api/apps/:appId/reports/:reportId`      | Returns one report                                                       |
| `PUT /api/apps/:appId/reports/:reportId`      | Saves a report. Send the `revision` you edited; 409 if it is out of date |
| `DELETE /api/apps/:appId/reports/:reportId`   | Deletes a report (204)                                                   |
| `GET /api/apps/:appId/reports/:reportId/data` | Runs a saved report                                                      |
| `POST /api/apps/:appId/reports/preview`       | Runs an unsaved definition                                               |
| `GET /api/apps/:appId/reports/options`        | Suggests platforms, app versions and event names from the last 90 days   |

A report body looks like this:

```json
{
  "name": "Weekly health",
  "description": "What we review on Mondays",
  "visibility": "shared",
  "definition": {
    "range": { "type": "relative", "days": 7 },
    "filters": { "platforms": ["ios"], "appVersions": [] },
    "widgets": [
      { "id": "users", "type": "kpi", "metric": "active_users" },
      { "id": "purchases", "type": "trend", "metric": "events", "event": "purchase", "title": "Purchases" },
      { "id": "versions", "type": "breakdown", "dimension": "app_version", "metric": "crash_free_sessions", "limit": 5 },
      { "id": "crashes", "type": "top_issues", "fatalOnly": true, "limit": 10 }
    ]
  }
}
```

Use `{ "type": "absolute", "from": "2026-06-01", "to": "2026-06-30" }` for fixed dates. Widget IDs are 1 to 40 letters, digits, `_` or `-`, unique within the report.

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" https://pulso.example.invalid/api/apps/APP_ID/reports/REPORT_ID/data
```
