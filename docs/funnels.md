# Funnels and paths

[Español](funnels.es.md)

Under **Engagement → Funnels** the dashboard answers two questions: how many users move through a sequence of steps, and what users do right before or after one event. Both read data only and need the `read` permission, so members and API tokens can call them.

## Funnels

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/funnel" \
  -d '{"steps": ["paywall_viewed", {"event": "purchase_completed", "where": [{"property": "plan", "op": "eq", "value": "pro"}]}], "days": 30, "windowHours": 24, "mode": "closed"}'
```

The response is one row per step: `name`, `users`, `conversion` (overall), `stepConversion` (from the previous step) and `medianSecFromPrev`. Requests that send plain event names and no `mode` behave exactly as before.

| Field         | Values                                                      | Meaning                                                                                                                             |
| ------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `steps`       | 2 to 10 event names or `{ event, where }`                   | A step with `where` only matches events whose properties meet every condition (up to 5).                                            |
| `windowHours` | 1 to 2,160, default 24                                      | Every step of an attempt must happen within this time from the attempt's first step.                                                |
| `mode`        | `closed` (default) or `open`                                | Closed funnels start at step 1. Open funnels let users enter at any step and then continue in order.                                |
| `days`        | 1 to 365, default 30                                        | Date range, in UTC days ending today.                                                                                               |
| `where[].op`  | `eq`, `neq`, `contains`, `gt`, `lt`, `exists`, `not_exists` | Values compare as text (`contains` ignores case). `gt` and `lt` compare numbers. A missing property matches `neq` and `not_exists`. |

### Definitions

| Figure             | How it is measured                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closed funnel      | Each user counts once, at the furthest step reached in one attempt. Every repeat of step 1 opens a new attempt and steps from different attempts are never combined. Only identified users count. |
| Open funnel        | An attempt may start at any step k and must then continue k+1, k+2… in order, with the same window. A step counts every user that some attempt covered.                                           |
| Overall conversion | Closed: users at the step over users at step 1. Open: users at the step over every user who entered at some step.                                                                                 |
| Step conversion    | Users who went from the previous step to this one in one attempt, over users at the previous step. In an open funnel step 1 has no step conversion.                                               |
| Median time        | Median time from the previous step inside the attempt that went furthest (closed) or the earliest attempt that covered both steps (open).                                                         |

### Breakdown by platform or version

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/funnel/breakdown" \
  -d '{"steps": ["paywall_viewed", "purchase_completed"], "by": "app_version"}'
```

It takes the same body plus `by` (`platform` or `app_version`) and returns `{ by, segments: [{ value, users, steps }], omitted }`. Each user belongs to the platform or version of the event that let them enter the funnel, so a user who upgraded halfway stays with the version they started on. Events without the value fall under `unknown`. The 15 segments with the most users are returned; `omitted` counts the rest.

## Paths

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/paths" \
  -d '{"event": "Paywall", "direction": "forward", "depth": 3, "branches": 5, "kind": "screen"}'
```

| Field             | Values                               | Meaning                                                                                         |
| ----------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `event`           | Event or screen name                 | The anchor. Each session counts once, from its first event that matches the anchor and `where`. |
| `where`           | Up to 5 property filters             | Same operators as funnel steps, applied to the anchor.                                          |
| `direction`       | `forward` (default) or `backward`    | Events after the anchor, or before it, in the same session.                                     |
| `depth`           | 1 to 6, default 3                    | How many events to follow.                                                                      |
| `branches`        | 1 to 10, default 5                   | Children kept per node. Smaller ones merge into one `other` node.                               |
| `kind`            | `all` (default), `screen` or `track` | Which events make up the path.                                                                  |
| `collapseRepeats` | `true` (default) or `false`          | Treat consecutive repeats of one event as a single step.                                        |
| `days`            | 1 to 365, default 30                 | Only anchors inside this range count.                                                           |

The response is a tree in breadth-first order: `{ event, direction, depth, sessions, sampled, nodes }`. Every node has `id`, `parent`, `depth`, `type` (`event`, `end` when the session ended or, going backward, started, and `other`), `name`, `sessions` and `share` of the anchor sessions.

### Limits

Paths read at most the 5,000 most recent sessions that contain the anchor and the first 1,000 screens and events of each one; `sampled` is `true` when more sessions matched. Funnels stream events one user at a time, so memory stays flat as data grows. All queries are scoped to one app and one date range.
