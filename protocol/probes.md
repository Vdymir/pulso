# External probes

How a program on another machine watches a Pulso server and tells it what it saw. SDKs never use any of this. See the [guide](../docs/external-probes.md) and the schemas [probeReport](schemas/probeReport.json), [probe](schemas/probe.json) and [probes](schemas/probes.json).

A probe belongs to the server and not to an app. What it reports is evidence from outside, kept apart: it never changes the history of a [monitor](monitors.md) or a [service incident](service-incidents.md).

## Health

`GET /health` is public. It answers 200 `{"ok":true}`, or 503 `{"ok":false}` when the database cannot be read. With `?background=1` the 200 also has `background`: `ok`, or `stalled` when the server has not finished a round of its alerts in 20 minutes, or of its monitors in 5. It is still a 200, because a server that answers should not be restarted for that. A server before 1.21.0 leaves `background` out, which says nothing. From 1.25.0 on it also has `disk`: `ok`, `low` when it already refuses some telemetry of backends, or `full` when the apps have to wait.

## Report

`POST /v1/probe/report` with `Authorization: Bearer prb_…`, the credential of one probe. No other credential works there, and this one works nowhere else.

| Field              | Meaning                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`          | `1`                                                                                                                                                                                                     |
| `sentAt`           | Epoch milliseconds by the clock of the probe. The server only uses it to say how far that clock is from its own                                                                                         |
| `everySeconds`     | When to expect the next report, 60 to 604,800                                                                                                                                                           |
| `state`            | `ok` or `stalled`, what `/health` just said                                                                                                                                                             |
| `pausedForSeconds` | How much longer the probe holds its messages, or null                                                                                                                                                   |
| `outages`          | Up to 10 that ended: `id` (a UUID made by the probe), `kind` (`down` or `stalled`), `reason`, `startedAgoMs`, `lastFailureAgoMs`, `endedAgoMs`, and `upMs`, the part of that time when Pulso did answer |

- `reason` is `timeout`, `connection`, `dns`, `tls`, `http_error`, `redirect`, `not_pulso`, `database` or `background`.
- Times go as milliseconds before the report, 400 days at most. The server counts back from its own clock, puts times that contradict each other in order and never moves an outage that it already has.
- The answer is 200 with `accepted`, the IDs that the server has. The probe forgets those, and sends the rest again. An ID counts once for each probe, however many times it comes.
- 401 is a credential that is wrong, replaced or deleted. 413 is a body over 8,192 bytes. 422 is a report that is not valid. 429 is another one within 5 seconds, with `Retry-After`.

A probe is `waiting` until its first report. It is `silent` when nothing came for 3 times `everySeconds`, and at least 15 minutes. The time that the server was stopped or asleep does not count.

## Routes for admins

They need the `admin` permission, which API tokens never have.

| Route                             | Answer                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /api/probes`                 | `probes`, each with its last 20 outages, and the `destinations` that can be chosen |
| `POST /api/probes`                | 201 with `probe` and `secret`, which is shown once. 409 with 20 probes             |
| `PUT /api/probes/:id`             | 200 with the probe                                                                 |
| `POST /api/probes/:id/credential` | 200 with `probe` and a new `secret`. The one before stops working                  |
| `DELETE /api/probes/:id`          | 204. Its credential stops working and its outages are deleted                      |

A body has `name` and `destinations`: up to 5 [alert destinations](../docs/alert-destinations.md), except issue trackers, that are told once when the probe goes silent and once when it is back. Those notifications have the kinds `probe_silent` and `probe_silent_recovered`, and `pulso` as the ID of the app. They are not in the deliveries of any app.

The audit log keeps `probe.create`, `probe.update`, `probe.rotate` and `probe.delete`, never a credential. Reports are not in it.
