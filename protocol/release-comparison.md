# Release comparisons

Two releases side by side, from the events that apps already send. Only the server and the dashboard take part: SDKs send the `ctx` of [deployment-context.md](deployment-context.md) and never call these routes. See the [guide](../docs/release-comparison.md).

A comparison **describes a difference between two groups of people, never its cause**. Nobody is given a release at random. It does not recommend anything either: see [release-recommendation.md](release-recommendation.md) for that.

## Sides

A side is a `baseline` or a `candidate`, and names at least one of `appVersion`, `buildNumber`, `updateId`, `releaseId` and `deploymentId`. A record belongs to a side when its own `ctx` has every value that the side names.

- **Apart.** Both sides must name one field with different values. Otherwise a record could belong to both, as with a version against an update of that version, and the request is refused.
- **One platform.** `platform` is required, because releases have different mixes of platforms and that alone moves every figure.
- **Never guess.** A record without a value that a side or the segment names is unknown. It is counted in `coverage.unknown` and belongs to neither side.
- **Observed, not offered.** People belong to a side because a session, event or measurement of theirs ran it. The percentage of an [OTA rollout](ota.md#rollouts) says who may get an update, not who has it, so it is only shown in `offered`, as it is now.
- **The record decides, not the session.** An update can restart the app inside a session, which keeps the context of its first event. A session that also ran something else is `mixed` and is not in the crashed sessions of either side.
- **People who ran both** are in both sides, each time from their first record there, and `coverage.sharedUsers` counts them. Without them, one side would keep only the people who never update.
- **Consent.** Sessions, events and measurements need analytics consent, and only they make someone part of a side. Errors of anyone else are in `outside` and in no share.

## Windows

| `window.mode`          | What is read                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `concurrent` (default) | Both sides over the same time: from the later of their first records to the earlier of their last ones, inside the last `days` (30 by default) or `range`. Without such a time, `metrics` is `null` |
| `historical`           | Each side over its own `{ from, to }`. For releases that never coincided. Seasons, campaigns and everything else that changed in between are in the difference                                      |

Dates are whole UTC days, both included, up to 366. `segment` narrows both sides alike by `environment`, `channel`, `runtimeVersion` and `users`: `new` people have their first stored session inside the window, and `returning` ones before it.

## Figures

| Field          | Over                                                   | What it counts                                                                                                                                     |
| -------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crashes`      | People on that side                                    | People with a fatal error linked to a session. `sessions` has the crashed sessions, without an interval                                            |
| `errors`       | People on that side                                    | People with an error that was not fatal                                                                                                            |
| `startup`      | Cold `app.start`                                       | p50 and p95, only from the `source` that both sides share. The rest are in `leftOut`                                                               |
| `screens.rows` | `screen.load` of the 10 screens with most measurements | p50 and p95 of each one                                                                                                                            |
| `http.rows`    | `http.request` of the 10 routes with most measurements | p50, p95 and `failureRate` (status 0 or 5xx) of each one                                                                                           |
| `conversion`   | People on that side                                    | People who did the event on the same side, within `followUpHours` of their first record there                                                      |
| `activation`   | People whose first stored session ran that side        | The same, for the `activation` event and from that first session                                                                                   |
| `purchases`    | People on that side                                    | People with a first payment (`INITIAL_PURCHASE` or `NON_RENEWING_PURCHASE`, in production) in that time, whose last record before it ran that side |
| `funnel.steps` | People who took the first step on that side            | People who reached each step in order, on the same side, within `windowHours`                                                                      |

- **Detached crashes.** Fatal reports without a session, such as native crashes sent on the next launch, are in `crashes.detached` by side, and in `crashes.unplaced` when they do not say enough to belong to one. They are in no share.
- **Follow-up.** Conversion, activation, purchases and funnels only include people whose whole time has passed. The others are in `waiting`, so the newer side does not look worse for being newer.
- **Purchases** say nothing about the build that sold them. One whose buyer was last seen running something else, or that another platform's store sold, is in `unattributed`. One without a known user is in `withoutUser`.
- **Percentiles** read the newest 200,000 measurements of each kind and window. `sampled` says when there were more.

## Evidence

Every comparison has `baseline` and `candidate` (`value`, `low`, `high`), `difference` (candidate minus baseline, with `low` and `high`), `change` (the difference as a fraction of the baseline), `result` and `reason`.

| `result`              | When                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `worse`, `better`     | The interval of the difference leaves zero out. Percentiles also have to move at least 5%                       |
| `no_clear_difference` | It does not. That is not proof that both are equal: read the interval                                           |
| `insufficient`        | There is not enough to tell, and `reason` says why. The values that exist are still there, without a difference |

| `reason`            | Meaning                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `no_data`           | The app never sent it, or nobody did it on either side. No errors may mean that they are not reported |
| `few_users`         | A side has fewer than 100 people, or 30 for percentiles                                               |
| `follow_up`         | It is too soon: too few people have had their whole follow-up time                                    |
| `different_sources` | The app starts of both sides count from different moments                                             |
| `wide_tail`         | Too few measurements beyond the percentile to bound it                                                |

Intervals are at 95%. Shares use Wilson's, and their difference Newcombe's. Percentiles use Woodruff's, with a variance counted by person because the measurements of one person are not independent, and their difference combines both intervals as Newcombe does. Percentiles read together (p50 and p95 of startup, all the screens, all the requests) and the steps of a funnel share the 5% error (Bonferroni). Different sections do not, and neither does looking again every day: expect a false difference now and then.

`notes` lists what to keep in mind: `no_overlap`, `historical`, `different_lengths`, `under_a_week`, `shared_users` (over 10% of the smaller side), `new_user_mix` (the share of new people differs by over 10 points), `mixed_updates` (a side has several OTA updates), `unknown_records` (over 5%), `detached_fatals`, `unattributed_purchases` and `sampled`. Clients must accept new values.

## Routes

Admin routes for members and tokens with the `read` permission on the app. They store nothing, and their answers have counts and never identities.

| Route                                                  | Purpose                                                                                                                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/apps/:appId/release-comparison`             | Compares ([schema](schemas/releaseComparison.json)). Unknown fields are refused with 400, so a typo is not missed                                                         |
| `GET /api/apps/:appId/release-comparison/options?days` | The 50 latest values of each field on each platform, with people and the first and last time they were seen in the last `days` (30 by default). Nothing here is a verdict |
