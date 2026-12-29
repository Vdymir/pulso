# Incidents of monitored services

What Pulso writes down when a [monitor](monitors.md) is down, the maintenance of services, and the notices about both. SDKs never call these routes, and nothing here changes what they send. See the [guide](../docs/service-incidents.md) and the schemas: the answers [serviceIncidents](schemas/serviceIncidents.json), [serviceIncident](schemas/serviceIncident.json) and [maintenance](schemas/maintenance.json), and the requests [serviceIncidentNote](schemas/serviceIncidentNote.json), [maintenanceWindow](schemas/maintenanceWindow.json) and [maintenanceChange](schemas/maintenanceChange.json).

A **service incident** is not an [external incident](release-recommendation.md). People write down external incidents, and they hold back the verdicts about releases and fixes. Pulso writes down service incidents by itself, from one place, which does not prove that users were affected. So it never creates or changes an external one, and a service incident changes no verdict. [incident-impact.md](incident-impact.md) says what happened in the apps meanwhile.

## Routes

All are under `/api/apps/:appId`. Times are epoch milliseconds.

| Route                                                    | Access   | Answer                                                            |
| -------------------------------------------------------- | -------- | ----------------------------------------------------------------- |
| `GET /service-incidents`                                 | `read`   | `open`, `incidents` and `next`                                    |
| `GET /service-incidents/:id`                             | `read`   | `incident`, `timeline`, `maintenance` and `notices`               |
| `PUT` or `DELETE /service-incidents/:id/acknowledgement` | `write`  | The same as the previous one. 409 once it ended                   |
| `POST /service-incidents/:id/notes`                      | `write`  | 201 with the same. 409 with 20 notes                              |
| `DELETE /service-incidents/:id/notes/:noteId`            | `write`  | 200 with the same                                                 |
| `GET /maintenance`                                       | `read`   | `windows`: active and planned, and the last 50 that ended         |
| `POST /maintenance`                                      | `manage` | 201 with the window. 409 with 100 that did not end                |
| `PUT /maintenance/:id`                                   | `manage` | 200 with the window. 409 if it ended or `revision` is another one |
| `DELETE /maintenance/:id`                                | `manage` | 200 with the window that ended now, or 204 if it did not begin    |

`GET /service-incidents` takes `state` (`open`, `ended` or `all`, the default), `monitor`, `limit` (1 to 50, 20 by default) for the ones that ended, `before`, the `next` of the previous answer, and `from` and `to`, to get only the ones that lasted at some moment of that time. All the open ones come first, in the first page only. `open` counts the ones of the whole app.

A field that is not valid is a 400, and an ID that does not exist or is of another app is a 404. The audit log keeps `service_incident.acknowledge`, `service_incident.unacknowledge`, `service_incident.note`, `service_incident.note_delete`, `maintenance.create`, `maintenance.update` and `maintenance.end`, never the text of a note. An acknowledgement that changes nothing is not kept.

## Lifecycle

- One incident belongs to one monitor, and a monitor has one open at most. The database enforces it.
- It is written with the check that takes the monitor to `down`. `startedAt` is the first failure in a row, and `detectedAt` that check. `endedAt` is the first success of the row that takes it to `up`.
- `startedExact` is `false` when that failure was not kept: it began then or before. It only happens when a server is updated with monitors that are already down.
- When the first failure of a fall comes less than 30 minutes after `endedAt`, with the same target and without a gap, the same incident goes on: `reopened` grows, and the time in between goes to `upMs`.
- `downMs` + `upMs` + `unobservedMs` is the time from `startedAt` to `endedAt`, or to the last thing known. A check stands for as long as in the [history](monitors.md#history), and the rest is `unobservedMs`.

| `state`   | When                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------- |
| `down`    | It is open and recent checks see it                                                                                   |
| `unknown` | It is open and the monitor is not `down` now: results are old or inconclusive, or monitoring is off. Never a recovery |
| `ended`   | It has `endedAt` and `endReason`                                                                                      |

| `endReason`      | When                                                                                   | `endedAt`         |
| ---------------- | -------------------------------------------------------------------------------------- | ----------------- |
| `recovered`      | The monitor is `up`                                                                    | The first success |
| `paused`         | It was paused                                                                          | The last failure  |
| `target_changed` | What it asks for changed                                                               | The last failure  |
| `deleted`        | It, or its service, was deleted. `monitorId` and `serviceId` become `null`             | The last failure  |
| `unobserved`     | No conclusive result for 24 hours, or for three intervals and a minute if that is more | The last failure  |

An open incident follows the names of its monitor and service. One that ended keeps the ones it had.

`reasons` counts failed checks by the `reason` of [monitors.md](monitors.md#results). `timeline` has, oldest first, `recovered`, `reopened`, `ended`, `acknowledged`, `unacknowledged`, `note` (with `text`) and `unobserved` (from `from` to `at`). `by` is who did it, and `null` for what Pulso saw. Names and notes are text written by people: show them as text.

## Maintenance

`POST /maintenance` takes `serviceId` or `monitorId`, `startsAt` (`null` or absent is now), `endsAt` and `note`. `PUT` takes `startsAt`, `endsAt`, `note` and the `revision` that was read. A window lasts up to 14 days and starts up to a year ahead. What already passed cannot change.

Checks, incidents and availability go on as always. Only the notices wait: an incident that is still `down` is told with the first check that fails at or after `endsAt`. `inMaintenance` says whether it began during a window, and `maintenanceUntil` of a monitor until when one covers it now.

## Notices

`POST /alerts` takes the kind `service`, with `environment` (`null` for all), `reminders` and `certificates` (both `true` by default). Destinations that open tickets are refused. In a webhook, `kind` is one of these, and `facts` has `total` and up to 5 `items`, or `certificates`:

| `kind`              | When                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `service_down`      | A monitor is down                                                                                                  |
| `service_reminder`  | 1, 6 and 24 hours after that, while nobody acknowledges it                                                         |
| `service_recovered` | It recovered, and the destination had heard of the fall                                                            |
| `service_ended`     | It ended in another way, and the destination had heard of the fall                                                 |
| `certificate`       | 14, 7, 3 or 1 days before a certificate expires, when it does, or when it has a [problem](monitors.md#certificate) |

For each rule and destination, there is at most one message of each kind every 3 minutes, about everything that happened. A message that waits for a retry and is no longer true is `suppressed`, and what happened next is told instead.
