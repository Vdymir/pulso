# Logs of backends

How a Pulso server takes the logs of the backends of an app, with [OTLP over HTTP](https://opentelemetry.io/docs/specs/otlp/#otlphttp), and what the admin routes answer. SDKs never use any of this. See the [guide](../docs/backend-logs.md).

## Send logs

`POST /v1/logs` takes an `ExportLogsServiceRequest` in binary Protobuf. The format, the compression, the statuses, `Retry-After` and the credentials are the ones of [`POST /v1/traces`](backend-traces.md#send-spans), and the size of a request too. It also has no CORS. The turn, the places for requests at once, the limit per minute and the space are apart from those of the traces, so neither signal leaves the other without them.

A credential takes logs only when `logs` is one of its `signals`. Otherwise the answer is a 403, as with `PULSO_LOGS=off`.

The [service and the environment](backend-traces.md#which-service-they-belong-to) are found as for spans.

## Logs that are not stored

These are the reasons in `partial_success` and in `rejected`. The rest of the request is stored.

| Reason                               | When                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `too_old`                            | It is from before the days that the server keeps                                                               |
| `no_service`, `invalid_service`      | Without `service.name`, or with one that is not valid                                                          |
| `other_service`, `other_environment` | Not the one of the credential                                                                                  |
| `too_many_services`                  | The app already has 50 with logs                                                                               |
| `too_many_logs`                      | The ones after the first 20,000 of a request                                                                   |
| `storage_full`                       | The space for logs is full, or over 90% for a log under `error`. It is not a 503, as with spans                |
| `disk_full`                          | The log is under `error` and the disk of the server has little room. With less room still, everything is a 503 |

A log under the `minLevel` of its credential is no problem of the sender, so it is not in `partial_success`. It counts in `filtered`, by its level.

## What is read of a log

- **Level.** `severity_number`. Without it, `severity_text` when it is a common name, then `error` when it has `exception.type`, and otherwise `info`, which counts as `unspecified` when it is left out.
- **Time.** `time_unix_nano`. Without it, or over an hour ahead, `observed_time_unix_nano`, and then when it arrived. `timeSource` says which one. A log is kept by when it arrived.
- **Text.** The body when it is a text, or its `message` or `msg` when it is a map or a text with JSON or logfmt. Without a body, `exception.message`. No more than 4 KiB are read.
- **Trace.** `trace_id` and `span_id`. When they are not valid, the log has none.
- **Names.** The scope as `logger`, `event_name` or the attribute `event.name`, and `exception.type` or `error.type`, cleaned as the names of spans.

Nothing else is read: no other attribute, no stack trace, no list.

The text is never stored as it came. The server takes its first line, up to 1,000 characters, and removes secrets, personal data, SQL and parameters of URLs, also when the app turned scrubbing off, and the values after the keys that the app redacts. Then `logs.text` of the credential decides:

| `text`               | What stays                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `template` (default) | Up to 300 characters, with `[n]`, `[id]`, `[value]`, `[text]` and `[redacted]` instead of what changes from one to the next |
| `message`            | Up to 500 characters of the cleaned line, and the template                                                                  |
| `none`               | Nothing                                                                                                                     |

Logs of a service with the same template, logger, event and type of error are a **group**. After 1,000 in a service, 500 for logs under `error`, new ones go in `(other messages)`.

## The same request twice

A log has no ID in OpenTelemetry. The server remembers the hash of each decompressed request for an hour, by credential, and how many of its logs were read. The same bytes again count as `accepted` and `repeated`, and are not stored. If the first time ended in a 503 halfway, it goes on where it stopped. A sender that groups its logs in another way before it tries again makes duplicates, and so does a request without any time, which is never compared.

## Admin routes

All are under `/api/apps/:appId`. Times are Unix milliseconds.

| Route                            | Permission | Answer                                                                                                                |
| -------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /backend-logs`              | `read`     | [Logs](schemas/backendLogs.json), the newest first                                                                    |
| `GET /backend-log-groups`        | `read`     | [The 100 most common groups](schemas/backendLogGroups.json)                                                           |
| `GET /backend-telemetry`         | `read`     | `logs` has [the state of their reception](schemas/backendTelemetry.json)                                              |
| `PATCH /backend-credentials/:id` | `manage`   | 200 with `credential`. [Body](schemas/backendCredentialChange.json): `signals`, `logs` or both. What is missing stays |

Both lists take `environment`, `service`, `level` (this one and worse), `text`, `from` and `to`. The first one also takes `trace`, `group`, `cursor` and `limit` (1 to 100, 50 by default). Other parameters are a 400. Without `from` they cover 24 hours, or all that is kept with `trace`.

`text` is up to 8 words and 100 characters. Every word has to be somewhere in the message, the logger, the event or the type of the error. Nothing in it is a pattern, and only the case of ASCII letters is ignored. The groups look for it in the template.

One answer reads up to 500,000 logs, or for about 1.5 seconds. `next` is the `cursor` of the older ones, and stays right while new logs arrive. When the answer ended before the page was full, `searchedFrom` says from when it looked, and `logs` may be empty with a `next`. In the groups `onlyFrom` says it.

The audit log keeps `backend_credential.update`, with what it could write before and after.
