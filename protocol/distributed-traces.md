# Traces from the app to the backend

How a Pulso server joins the requests of an app with the [spans of its backends](backend-traces.md). See the [guide](../docs/distributed-traces.md).

## What clients send

A client adds `traceparent`, version `00` of [W3C Trace Context](https://www.w3.org/TR/trace-context/), to a request only when all of these hold: its origin equals one that the app listed, analytics and performance consent are granted, the client is open, and the app did not put its own. The flags are `01`, or `00` when the client dropped the trace by sampling. It never sends `tracestate` or baggage, and does not set the random flag of Level 2. The list is empty by default.

[fixtures/trace-propagation.json](fixtures/trace-propagation.json) has the cases that every SDK runs: which origins are equal, and which states stop the header. Clients decide before the request leaves, and do not follow what the HTTP library does with a redirect.

A `perf` event whose `name` is `http.request` may have `propagated`:

| `propagated` | Meaning                                                                                |
| ------------ | -------------------------------------------------------------------------------------- |
| `true`       | The client gave the request a `traceparent`                                            |
| `false`      | It did not: the origin is not listed, or the request already had one                   |
| Absent       | The app lists no origins, or the client is older than 1.23.0. Never read it as `false` |

## Joined trace

`GET /api/apps/:appId/distributed-traces/:traceId` needs `read`, like the sessions, and answers [distributedTrace.json](schemas/distributedTrace.json). It is a 404 when the app has nothing of that trace on either side.

- A span of a backend goes under the span of the app whose `spanId` is its parent, in the same trace **and** the same app. A span of a backend with that ID goes first, so data sent with the public key cannot take the place of a backend.
- When an app repeats a `spanId`, the first one that arrived counts, and `repeatedSpans` says how many did not.
- Each side is read up to 1,000 spans. `omittedSpans` counts the rest.

### Times

Clocks of both sides are never compared. `offsetMs` counts from the first span of the app, is never negative, and `placed` says how it is known:

| `placed`   | Meaning                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `clock`    | From the clock that it shares with its parent                                                                     |
| `centered` | An estimate: in the middle of its parent, as if going and coming back took the same. Attempts keep their distance |
| `start`    | It lasts longer than its parent, so both start together                                                           |

`requests[].backend.durationMs` is of the clock of the backend, and counts once what overlaps. `outsideMs` is the rest of the request, and not a measure of the network. It is null when the backend took longer than the request.

### `answer`

| Value                | When                                                                     |
| -------------------- | ------------------------------------------------------------------------ |
| `backend_failed`     | The status is 5xx, and a span right under the request has an error       |
| `failed_between`     | The status is 5xx, and none has                                          |
| `lost_after_backend` | The app got no answer (status 0), and a backend has spans of the request |
| `mostly_backend`     | Two thirds of the time or more were in the backend                       |
| `mostly_outside`     | One third or less were                                                   |
| `both`               | Something in between                                                     |
| `unknown`            | The backend took longer than the request, or the request has no duration |

### Missing sides

`not_received` means that no span came. It never means that the request did not arrive. `reasons` are possibilities, except `no_context`, `no_backend_telemetry` and `expired`, which are known:

| `requests[].backend.reasons` | Meaning                                               |
| ---------------------------- | ----------------------------------------------------- |
| `no_context`                 | `propagated` is `false`                               |
| `context_unknown`            | `propagated` is absent                                |
| `no_backend_telemetry`       | No backend sends spans to this app                    |
| `expired`                    | Older than the days that the server keeps of backends |
| `still_arriving`             | It ended less than 10 minutes ago                     |
| `network`                    | The app got no answer                                 |
| `sampled_out`                | The backend or a Collector may not have kept it       |
| `not_instrumented`           | What answered may not continue traces                 |
| `not_stored`                 | The server may have refused it                        |
| `unavailable`                | The server cannot read its file of spans now          |
| `omitted`                    | The trace has more spans than the ones that were read |

`unlinked` has the spans of backends under no span of the app, with their own clock, and its `reasons`: `no_parent`, `parent_missing`, `not_recorded` (consent or sampling), `still_arriving`, `deleted`, `other_caller` and `omitted`. Clients must ignore values that they do not know.

## Other answers that grew

| Route                               | New, only when there is something to say                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /traces/:traceId`              | `joined: true` when the joined trace has more to show, and `propagated` in its spans                    |
| `GET /issues/:issueId/diagnostic`   | `propagated` and `backend` in the requests of [`facts.network`](issue-diagnostic.md#facts)              |
| `GET /service-incidents/:id/impact` | `reach`: how many failed requests reached a backend. It does not change the [level](incident-impact.md) |
| The timeline of a session           | `traceId` in the requests that a backend may have continued                                             |
| `GET /users/:userId/export`         | `backendSpans`, with `note`, `truncated` and `spans`                                                    |

## Trust and people

Anybody with the public key can send spans of the app with any trace ID. They only change what is under `app` and `requests`; no figure of a backend reads them.

No table of the backends has a person. Erasing one gives the spans of the backends of their traces a new random trace ID, and removes the parents that pointed to their requests. The figures of the backends stay the same.
