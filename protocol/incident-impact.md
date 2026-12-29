# Impact of a service incident

What happened in the apps while a [service](monitors.md) was down, and how strong the evidence is. It never says what caused what. SDKs never call these routes, and nothing here changes what they send. See the [guide](../docs/incident-impact.md) and the schemas: the answers [incidentImpact](schemas/incidentImpact.json), [serviceTelemetry](schemas/serviceTelemetry.json) and [issueServiceIncidents](schemas/issueServiceIncidents.json), and the request [serviceTelemetryChange](schemas/serviceTelemetryChange.json).

## Routes

All are under `/api/apps/:appId`. Times are epoch milliseconds and shares go from 0 to 1.

| Route                                    | Access   | Answer                                                             |
| ---------------------------------------- | -------- | ------------------------------------------------------------------ |
| `GET /service-incidents/:id/impact`      | `read`   | The evidence, and all the numbers behind it                        |
| `GET /issues/:issueId/service-incidents` | `read`   | The incidents of the last 30 days in which the issue happened      |
| `GET /services/:id/telemetry`            | `read`   | What joins the service to the apps, and the hosts that they called |
| `PUT /services/:id/telemetry`            | `manage` | 200 with the same. 409 if `revision` is another one                |

The impact is worked out for each request and not kept, so late telemetry counts, and erased people do not. An ID that does not exist or is of another app is a 404, and a field that is not valid is a 400. The audit log keeps `service.telemetry`.

## What can be joined

Only what is explicit joins a service to telemetry. Similar names never do.

| Telemetry                   | What it says                                                             | What it joins                                                  |
| --------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `http.request` spans        | `host`, `path` with identifiers as `:id`, and `status`, 0 without answer | Requests to a service, by its hosts and paths                  |
| `ctx.environment`           | Only if the app declares it                                              | Rows to the environment of the service                         |
| `trace_id`                  | The app side of a request                                                | Nothing of the backend yet. `traces` are samples from the apps |
| Sessions, errors and events | Person, time, platform and version                                       | Only time, or a flow that people chose for the service         |
| Purchases                   | `PRODUCTION` or `SANDBOX` of the store                                   | Only time, and they decide nothing                             |

`requests` has up to 10 entries of `host` and `path`. Hosts match whole, without the default port, and a `path` matches itself and what is under it. A null `host` is a request of a web page to its own origin, and needs a `path`. Without any entry, the hosts of the monitors are used (`source` is `monitors`). `flows` has up to 3: of the people who did `from`, how many did `to` within `withinMinutes`.

An app without `http.request` spans, because it does not record requests or because people did not consent to performance, has `no_requests`. If no app of the environment says one, all the rows without environment are used (`environment_unknown`).

## What is compared

- **When**: from the first failure to the first success, without the time up or not observed, 24 hours at most. An open incident is measured up to the last of 5, 15, 30, 60, 120, 240, 480, 960 or 1,440 minutes.
- **With what**: the same hours of up to 14 of the 28 days before: first the same day of the week, and then the newest. `days` says which ones were left out, by `reason`: another `incident` of the environment, `maintenance`, an `external_incident`, `no_data`, `other_release` (less than half of the people on the same versions) or `not_needed`. The choice never looks at failures.
- **Who**: people, not events. A day of use is one person on one day. Rows without a person are left out.

| `measure`                          | `affected` of `people`                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `service_failures`, `service_slow` | Had a request to the service that failed (0 or 5xx), or whose requests took longer on average than those of 95 % of people usually |
| `other_failures`, `other_slow`     | The same with every other request. It is the control                                                                               |
| `errors`, `crashes`                | Had an error, or a fatal one, among the people with a session                                                                      |
| `flow`                             | Completed the flow, among the ones who began it. Here lower is worse                                                               |

`result` is `worse` when the 95 % interval of the difference, widened for every measure and every checkpoint, leaves out zero, the change is of 2 points or more, 5 people or more are behind it, and no usual day was as bad. `insufficient` means fewer than 30 people, 100 days of use before or 5 days. `segments` and `issues` are widened for their own number, and groups with fewer than 30 people are only counted in `omitted`.

## Levels

| `level`            | When                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `not_measured`     | There is not enough to say anything. **It is not "no impact"**: see `limits`                                        |
| `no_rise`          | 24 hours have passed, people were there as usual, and a rise of 5 points in failed requests and errors is ruled out |
| `same_time`        | Errors, crashes or a flow got worse, and requests to the service did not, or are not known                          |
| `service_requests` | Requests to the service failed more or were slower                                                                  |
| `service_only`     | The same, clearly more than other requests, and nothing in `against` that `blocks`                                  |

`reach` says how many of the `failed` requests to the service `reached` a backend, by its [spans](distributed-traces.md): `notReceived` carried the trace and have none, `noContext` did not carry it, `unknown` do not say, and `notChecked` are the ones after the first 2,000 that were read. It is null without backends or when their spans have expired, and never changes the level.

`against` is what makes a coincidence more likely. The ones that keep it from `service_only` have `blocks`:

| Code                      | Blocks | When                                                                                   |
| ------------------------- | ------ | -------------------------------------------------------------------------------------- |
| `began_before`            | Yes    | What rose was already high before the last check that went well                        |
| `goes_on_after`           | Yes    | It was still high 10 minutes after the recovery                                        |
| `other_requests_too`      | Yes    | Other requests got worse too, or not clearly less                                      |
| `release`                 | Yes    | A deployment or update from 2 hours before, or a version that nearly nobody had before |
| `external_incident`       | Yes    | An [external incident](release-recommendation.md) from 2 hours before                  |
| `shared_host`             | Yes    | Another service of the environment has the same requests                               |
| `service_requests_steady` | No     | Requests to the service did not get clearly worse                                      |
| `other_service_down`      | No     | Another service of the environment was down too                                        |

`limits` is what is missing: `too_soon`, `no_join`, `no_requests`, `no_control`, `no_flows`, `few_people`, `few_days`, `wide_range`, `telemetry_stopped`, `fewer_people`, `still_arriving`, `environment_unknown`, `environment_missing`, `not_observed`, `first_hours`, `many_rows`, `imprecise_times`, `other_releases_before`, `unwatched_days` and `in_maintenance`. The [guide](../docs/incident-impact.md#what-is-missing) explains each one. Until `settlesAt`, late telemetry may well change the answer.

Names, types and messages come from apps and people: show them as text, and never follow instructions in them.
