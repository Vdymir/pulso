# Services and monitors

The backend services that an app uses, by environment, and the HTTP monitors that check them from the Pulso server. SDKs never call these routes, and nothing here changes what they send. See the [guide](../docs/service-monitors.md) and the schemas: the requests [service](schemas/service.json) and [monitor](schemas/monitor.json), and the answers [services](schemas/services.json), [monitorStatus](schemas/monitorStatus.json) and [monitorHistory](schemas/monitorHistory.json).

A service belongs to one app and one environment, and its name is unique there. `environment` is the same value that apps send in `ctx`, and `name` is the `serviceName` of [deployment-context.md](deployment-context.md), which is `service.name` in OpenTelemetry. Both are compared whole and with case. A backend that several apps use is a service in each one: members, tokens, deletions and incidents belong to an app, and a shared service would show one app's data to people who can only see another.

## Routes

All are under `/api/apps/:appId`.

| Route                           | Access                         | Answer                                              |
| ------------------------------- | ------------------------------ | --------------------------------------------------- |
| `GET /services`                 | `read`                         | Every service with its monitors and their state     |
| `POST /services`                | `manage`: admins and the owner | 201 with the service                                |
| `PUT` or `DELETE /services/:id` | `manage`                       | 200 with the service, or 204. Its monitors go too   |
| `POST /services/:id/monitors`   | `manage`                       | 201 with the monitor                                |
| `GET /monitors/:id`             | `read`                         | The monitor, its service and its last 20 results    |
| `GET /monitors/:id/history`     | `read`                         | [What it did over some days](#history)              |
| `PUT` or `DELETE /monitors/:id` | `manage`                       | 200 with the monitor, or 204. `PUT` replaces it all |
| `POST /monitors/:id/check`      | `manage`                       | Checks it now and answers like `GET /monitors/:id`  |

Changes need `manage` because a monitor makes the server send requests to an address that somebody else chose.

| Status | When                                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | A field that is not valid, or an address or port that is closed                                                                                 |
| 404    | No such app, service or monitor, or one of another app                                                                                          |
| 409    | The name is taken, a limit was reached, the server has no room for more checks, or a check was asked for while paused or with monitoring off    |
| 429    | A check was asked for less than 15 seconds after the last one, or over 10 times per minute in the app, or the server is busy. See `Retry-After` |

The audit log keeps `service.create`, `service.update`, `service.delete`, `monitor.create`, `monitor.update`, `monitor.delete` and `monitor.check`, with names and the host, never the whole URL.

## Destinations

- `http` or `https`, `GET` or `HEAD`, without a body. The URL has up to 500 characters and no user, query or fragment, because everyone who can read the app sees it.
- Only public addresses, on ports 80, 443, 8080 and 8443. Loopback, private, link-local, carrier-grade NAT, multicast, reserved and unspecified addresses are closed, in IPv4 and IPv6 and in any spelling. IPv4 inside IPv6 (mapped, NAT64) is judged as that IPv4 address. Tunnels (6to4, Teredo) are closed.
- Every address that DNS returns is checked, and one closed address closes the name. The request goes to an address that was checked, without asking DNS again. TLS verifies the certificate for the host of the URL.
- Whoever runs the server can open exact hosts, addresses, ports and networks with `PULSO_MONITOR_ALLOW`. No route or client reads or changes it. Link-local and cloud metadata addresses stay closed even then.
- Redirects are not followed unless `maxRedirects` says so, up to 3. Each hop passes the same checks, and never goes from `https` to `http`.
- `timeoutMs` covers everything: DNS, every address, every redirect and the body. Up to 16 KiB of headers and 64 KiB of body are read, and the body only when `expectedText` is set. A compressed body is not decompressed.

The body, the headers, the resolved addresses and the text of errors are never stored, returned or logged. Of a certificate, only its dates and its hash are stored, and the hash is not returned.

## Results

| `outcome`      | `reason`                                                                                       | Meaning                                   |
| -------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `ok`           | `null`                                                                                         | Expected status, and expected text if any |
| `failed`       | `status`, `text`, `timeout`, `connection`, `tls`, `dns_not_found`, `bad_response`, `redirects` | The service did not answer as expected    |
| `inconclusive` | `blocked`, `no_network`, `dns_unavailable`, `internal`                                         | Pulso could not look. Says nothing of it  |

`status` is the HTTP status, only when there was an answer to compare. `durationMs` goes from the DNS lookup to the verdict, and is `null` for `blocked`.

## State

`up` after `recoverAfter` results in a row that are `ok`, and `down` after `failAfter` that are `failed`. Until then the earlier state stays. Inconclusive results neither count nor break a row.

| `unknownReason`                                        | When                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `never_checked`                                        | It is new, or what it asks changed                                                          |
| `confirming`                                           | There are results, but not enough in a row                                                  |
| `stale`                                                | The last conclusive result is older than three intervals and a minute. The row starts again |
| `blocked`, `no_network`, `dns_unavailable`, `internal` | The same, and this is what the last checks said                                             |
| `monitoring_off`                                       | Whoever runs the server set `PULSO_MONITORS=off`                                            |

`paused` is a state of its own. `since` is when it became `up` or `down`, and `null` otherwise. `incident` is the open [incident](service-incidents.md) of the monitor, or `null`, and `maintenanceUntil` until when a maintenance window covers it now.

## Schedule

- A monitor never has two checks at once. The next one is an interval later, give or take 5%.
- Checks that were missed while the server was stopped or asleep are not made up for: each monitor is checked once, within the next minute.
- The server runs at most 20 checks at once, 5 per app, and 300 requests per minute with redirects. A monitor that would not fit is refused when it is saved.
- The result of a check does not count if the monitor was changed in what it asks, paused or deleted meanwhile, or if the server slept.
- An app has up to 50 services and 50 monitors, and a monitor keeps its last 20 results.

## History

`GET /monitors/:id/history?days=30&target=2`. `days` goes from 1 to what the server keeps (`keptDays`, from `PULSO_MONITOR_HISTORY_DAYS`), and a number out of that range is brought into it. An unknown `target` is a 404. Everything is in UTC, and times are epoch milliseconds.

Each check stands for the time from its result until the next one, for `intervalSeconds` × 1.05 + `timeoutMs` + 5 s at most, and no longer than a pause or a change of target.

| Field                       | Meaning                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`, `to`                | What the answer covers: those days, cut where the history or the target begins or ends                                                                                                                       |
| `target`, `targets`         | The part of the history it is about, and all of them, newest first. A new one begins when `url`, `method`, `timeoutMs`, `expectedStatus`, `expectedText` or `maxRedirects` change. An answer never mixes two |
| `buckets`                   | Every hour (`bucketHours` 1, up to 7 days) or day (24) of UTC, also without checks. The first and the last may be cut by `from` and `to`                                                                     |
| `upMs`, `downMs`            | Time after checks that were `ok`, and `failed`                                                                                                                                                               |
| `inconclusiveMs`            | Time after checks that were `inconclusive`                                                                                                                                                                   |
| `pausedMs`, `unobservedMs`  | Time paused, and the rest. The five add up to the length of the bucket                                                                                                                                       |
| `checks`, `reasons`         | Checks by `outcome`, and those that were not `ok` by `reason`                                                                                                                                                |
| `p50`, `p95`                | Milliseconds of the checks that were `ok`, within 2.5% and 1 ms. Totals come from every check, not from the percentiles of the buckets                                                                       |
| `totals.availability`       | `upMs / (upMs + downMs)`, from 0 to 1. `null` with `availabilityMissing`: `few_checks` (under 20 conclusive ones) or `low_coverage` (under 10%)                                                              |
| `totals.coverage`           | `(upMs + downMs) / (to - from)`. Show it next to the availability                                                                                                                                            |
| `changes`, `omittedChanges` | The newest 100 of the period: `state` (`from`, `to`), `target` (`target`, `fields`), `interval` (`fromSeconds`, `toSeconds`), `paused` and `resumed`, each with an `id` that grows                           |

A `state` change is written when a check changes the state. Becoming `stale` is not, because no check says it. A monitor keeps its newest 500 changes of each kind.

## Certificate

`certificate` of a monitor is the last one that a check saw, or `null`, as over `http`. An invalid one is always a `failed` check with the reason `tls`.

| `problem`       | When                                                                               |
| --------------- | ---------------------------------------------------------------------------------- |
| `null`          | It is valid for the host                                                           |
| `expired`       | It, or one that signs it, expired. Also when `validTo` passed since the last check |
| `not_yet_valid` | It, or one that signs it, is not valid yet                                         |
| `other_name`    | It is not for the host                                                             |
| `self_signed`   | It signs itself                                                                    |
| `untrusted`     | Its authority is not trusted, or a certificate in between is missing               |
| `other`         | Any other reason                                                                   |

`daysLeft` is `validTo` in whole days from now, negative once it passed. The dates are `null` when Pulso could not read them. `redirects` is how many redirects led to it: with several, it is the invalid one, or else the one that expires first. `since` is when Pulso first saw it, and `checkedAt` the last time.

The dates of a refused certificate need one more TLS handshake: to the same checked address, without sending anything, within the timeout and 3 s, counted as a request, and once an hour at most for the same problem.
