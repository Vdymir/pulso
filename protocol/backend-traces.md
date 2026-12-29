# Traces of backends

How a Pulso server takes the traces of the backends of an app, with [OTLP over HTTP](https://opentelemetry.io/docs/specs/otlp/#otlphttp), and what the admin routes answer. SDKs never use any of this. See the [guide](../docs/backend-traces.md).

The senders are the OpenTelemetry SDKs and the Collector. Pulso adds nothing to the format, so any client of the specification works.

## Send spans

`POST /v1/traces` with:

- `Authorization: Bearer otlp_…`, the credential of a backend. Public keys, API tokens and credentials of probes do not work here, and this one works nowhere else.
- `Content-Type: application/x-protobuf` and an `ExportTraceServiceRequest`. JSON is a 415. There is no gRPC: the Collector turns it into HTTP.
- `Content-Encoding: gzip`, or none.

The route has no CORS headers, and its preflight is a 405, so pages cannot use it.

| Status | Body                         | Meaning                                                                                   | Send it again            |
| ------ | ---------------------------- | ----------------------------------------------------------------------------------------- | ------------------------ |
| 200    | `ExportTraceServiceResponse` | Read. `partial_success` has how many spans were not stored and why. It is empty otherwise | No                       |
| 400    | `google.rpc.Status`          | Not valid gzip or Protobuf, or the body was cut. Nothing was stored                       | No                       |
| 401    | `google.rpc.Status`          | The credential is wrong, replaced or revoked                                              | No                       |
| 403    | `google.rpc.Status`          | The operator turned the reception off, or the credential may only write logs              | No                       |
| 408    | `google.rpc.Status`          | The body took more than 30 seconds                                                        | Yes                      |
| 413    | `google.rpc.Status`          | Over 8 MiB, or 16 MiB once decompressed                                                   | No                       |
| 415    | `google.rpc.Status`          | Another format or compression                                                             | No                       |
| 429    | `google.rpc.Status`          | Too many spans per minute                                                                 | Yes, after `Retry-After` |
| 503    | `google.rpc.Status`          | Too many requests at once, no space on the disk, or their file cannot be written          | Yes, after `Retry-After` |

A `Status` has only `message`. An empty request is valid. The credential, the switch, the format and the limits are checked before the body is read, and the size while it is read and decompressed.

A span is identified by its trace, its own ID and its service. One that comes again counts as accepted and is stored once, so a batch can be sent again without harm. Spans may arrive in any order.

## Which service they belong to

A credential belongs to one app and one environment, and may name one service. Its `signals` are what it may write: `traces`, [`logs`](backend-logs.md) or both. Without them it writes traces.

- `deployment.environment.name`, or `deployment.environment` without it, must be the environment of the credential. Without any, the span takes that one.
- `service.name` must be the service of the credential, when it names one. A span without a name, or with the `unknown_service` of the SDKs, takes that one.
- A credential without a service takes any name of up to 80 characters. The first 50 services of an app are kept, by name and environment.

They are the names that telemetry carries. Pulso never adds a [service](monitors.md) because of them, and `serviceId` joins both when the names are the same. `service.namespace` and `service.instance.id` are not kept.

## Spans that are not stored

The rest of the request is. These are the reasons in `partial_success` and in `rejected`:

| Reason                               | When                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `invalid_id`                         | The trace, span or parent ID has another length, or is all zeros                            |
| `invalid_time`                       | No start, an end before the start, or over 30 days between them                             |
| `too_old`                            | It started before the days that the server keeps                                            |
| `in_future`                          | It starts over an hour from now                                                             |
| `no_service`, `invalid_service`      | Without `service.name`, or with one that is not valid                                       |
| `other_service`, `other_environment` | Not the one of the credential                                                               |
| `too_many_services`                  | The app already has 50                                                                      |
| `too_many_spans`                     | The ones after the first 20,000 of a request                                                |
| `storage_full`                       | The space for traces is full. It is not a 503, or every backend would keep trying for hours |

## What is kept

The IDs, the start and duration in microseconds, whether the status is an error, the kind, the name, `service.version` and these attributes, by their current name. The older name is read too.

| Attribute                                                            | Older name                                          |
| -------------------------------------------------------------------- | --------------------------------------------------- |
| `http.request.method`                                                | `http.method`                                       |
| `http.route`, `url.template`                                         |                                                     |
| `http.response.status_code`                                          | `http.status_code`                                  |
| `error.type`, or the type of the exception                           | `exception.type`                                    |
| `server.address` and `server.port`, only of a call to something else | `net.peer.name`, `peer.service` and `net.peer.port` |
| `db.system.name`                                                     | `db.system`                                         |
| `db.operation.name`                                                  | `db.operation`                                      |
| `db.collection.name`                                                 | `db.sql.table`, `db.mongodb.collection`             |
| `messaging.system`, `messaging.destination.name`                     |                                                     |
| `messaging.operation.type`                                           | `messaging.operation`                               |
| `rpc.system.name`                                                    | `rpc.system`                                        |
| `rpc.service`, `rpc.method`                                          |                                                     |
| `rpc.response.status_code`                                           | `rpc.grpc.status_code`                              |

Nothing else is read: not the message of the status, exceptions, events, links, nor any other attribute of the span, its scope or its resource. Names lose identifiers, query strings, quoted texts and SQL, and are scrubbed like the rest of Pulso, also when the app turned scrubbing off. The keys that an app redacts drop the attributes that contain them. A value that does not look like it should is dropped, and an error type becomes `_OTHER`.

After 1,000 different names in a service, new ones go under `(other operations)`.

## Sampling

The server keeps every span that it takes. When the sampler that chose a span wrote its threshold in `tracestate` ([`ot=th:…`](https://opentelemetry.io/docs/specs/otel/trace/tracestate-handling/#sampling-threshold-value-th)), the server keeps how many spans it stands for.

| `sampling` | Every span of the operation in that time      | `estimated`                    | Percentiles                          |
| ---------- | --------------------------------------------- | ------------------------------ | ------------------------------------ |
| `none`     | said that all were kept                       | The same as `received`         | Of all                               |
| `sampled`  | said its rate, and some was under 100%        | The sum of what they stand for | Weighted by what each one stands for |
| `unknown`  | did not say its rate, or at least one of them | Null                           | Of what arrived                      |

`received` and `errors` always count what arrived.

## Admin routes

All are under `/api/apps/:appId`. Times are Unix milliseconds.

| Route                                    | Permission | Answer                                                                                                                                                     |
| ---------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /backend-traces`                    | `read`     | [Up to 50 traces](schemas/backendTraces.json), by the span with which each one enters a service                                                            |
| `GET /backend-traces/:traceId`           | `read`     | [The first 1,000 spans](schemas/backendTrace.json) of a trace, or 404. [Joined with the app](distributed-traces.md) in another route                       |
| `GET /backend-operations`                | `read`     | [The 100 most common operations](schemas/backendOperations.json), with their percentiles                                                                   |
| `GET /backend-telemetry`                 | `read`     | [The state of the reception](schemas/backendTelemetry.json): last spans, reasons of 7 days, limits, space, and what is wrong with their file (`telemetry`) |
| `GET /backend-credentials`               | `manage`   | [The credentials](schemas/backendCredentials.json), without their secrets                                                                                  |
| `POST /backend-credentials`              | `manage`   | 201 with `credential` and `secret`, shown once. [Body](schemas/backendCredential.json). 409 with 20                                                        |
| `POST /backend-credentials/:id/rotation` | `manage`   | 200 with a new `secret`. [`overlapHours`](schemas/backendRotation.json), 0 to 168, is how long the old one works: 24 by default                            |
| `PATCH /backend-credentials/:id`         | `manage`   | 200 with `credential`. [Body](schemas/backendCredentialChange.json): `signals`, `logs` or both                                                             |
| `DELETE /backend-credentials/:id`        | `manage`   | 204. It stops at once, and its spans stay                                                                                                                  |

The first and the third take `environment`, `service`, `from` and `to`. The list also takes `operation`, `minMs`, `errors=1` and `sort` (`recent` or `slow`). Without `from` they cover 24 hours. Other parameters are a 400.

Spans and logs are in a file apart from the rest. While the server cannot read it, the routes of traces, operations and logs answer 503 with `error`, `detail` for whoever runs the server, and `problem`: `no_folder`, `corrupt`, `locked`, `disk_full`, `moving`, `stopped` or `failed`. `GET /backend-telemetry` still answers 200, with the same word in `telemetry.problem`, and in `telemetry.moving` the rows that an upgrade still has to move.

A trace enters a service with a span that has no parent, whose parent is in another process, or whose kind is server or consumer. Lists and percentiles only look at those, and at the newest 200,000: when there are more, `onlyFrom` says from when they count.

The audit log keeps `backend_credential.create`, `backend_credential.update`, `backend_credential.rotate` and `backend_credential.revoke`, never a secret.
