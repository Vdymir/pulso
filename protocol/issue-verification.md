# Verification of a fix

Whether an issue really happens less in the code of a [fix attempt](issue-fix.md), for each platform, with the later telemetry of the people who could have it. SDKs never call these routes. See the [guide](../docs/issue-verification.md) and the schemas of the [answer](schemas/issueFixVerification.json) and the [request](schemas/issueFixReview.json).

**It is what was observed, not a cause.** The same release has other changes, and nobody chose at random who got it. **A verdict never changes the issue**: no state resolves, reopens or ignores it.

## Routes

| Route                                                              | Access                      | Answer                                         |
| ------------------------------------------------------------------ | --------------------------- | ---------------------------------------------- |
| `GET /api/apps/:appId/issues/:issueId/fixes/:fixId/verification`   | `read` or `write`           | The verdict, computed on each read             |
| `PATCH /api/apps/:appId/issues/:issueId/fixes/:fixId/verification` | `write`: editors and admins | `{ revision, flows, dismissed }`, as it stands |

The body of `PATCH` has the `revision` that was read, 0 when there was none, and `flows`, `dismissed` or both. Each list replaces the stored one.

| Field       | Value                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `flows`     | Up to 10, one for each platform: `platform`, `kind` (`screen`, `event` or `operation`, a performance metric) and the exact `name` |
| `dismissed` | Up to 100 issue IDs that somebody checked and are another problem                                                                 |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 400    | A field that is missing, unknown or not valid                      |
| 401    | No token, or one that is wrong, expired or revoked                 |
| 403    | The token or the member cannot write                               |
| 404    | No such app, issue or attempt, or an app outside the token         |
| 409    | Another `revision` than the current one, which comes in the answer |
| 413    | A body over 20,000 bytes                                           |

A change is `issue.fix.review` in the audit log, with the attempt, the revision, the platforms with a flow and the dismissed issues. Repeating one that changes nothing answers 200 without a new entry.

## Which code has the fix

Every record is judged by its own [`ctx`](deployment-context.md), never by when it arrived. So an old version that somebody still uses, a report that was sent late and the crash of a previous session count for the code where they happened.

| `kind`     | Code                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `fix`      | The [registry](release-registry.md) has its deployment at exactly `fixCommit`                             |
| `declared` | Only `declaredReleases` or `declaredDeployments` say so. What was built from `affectedCommit` is left out |
| `before`   | It was in use before the fix was first seen                                                               |
| `later`    | First seen after the fix, and nobody said what it has. It is on neither side                              |
| `unknown`  | It does not say enough, or it matches several. It is on neither side                                      |

Matching uses the most exact thing that a record has: `deploymentId`, `releaseId`, `updateId`, and then version and build. A native crash without `updateId` cannot be placed when the fix came in an OTA update. With exact and declared code in use, only the exact one is judged, and `basis` says which one it was.

The fix starts when its code is **first seen running**, not when it was registered. Clocks may be wrong, so records from more than one day before the registration are not taken as its start. It is searched for 90 days after the registration.

## What is compared

The unit is a **day of use**: one person on one UTC day. The rate is the share of the days of use that reached the flow that had the error.

- `before`: up to `evaluationDays` before the fix, in code without it. Retention can shorten it.
- `withFix`: code with the fix, until the last check.
- `meanwhile`: the code from before, in the same days as the fix.
- `expected`: how many of the days of `withFix` would have had the error at the earlier rate.

### The flow

Not everybody who opens an app can have an error. The **flow** is what people reach before it. Pulso reads up to 200 earlier errors, of 5 people or more, and takes the screen that came before at least `minCoverage` of them, or else an event that the app sends. When several do, it is the one that is closest to the error most often. `source: "chosen"` is one that somebody corrected.

`exposure` is `general` when there is no flow. Then it is only known who used the app, and the state is never `verified`. `flowProblem` says why:

| `flowProblem`           | Meaning                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `errors_without_person` | The reports have no person, as the crashes that the system reports later to some SDKs |
| `few_errors`            | Fewer than 5 people with known steps                                                  |
| `nothing_in_common`     | No screen or event came before nearly all the errors                                  |
| `misses_errors`         | The chosen flow did not                                                               |

### The checks

Looking again and again finds good news sooner or later. So the plan is the one of [release recommendations](release-recommendation.md), with the same `settings`: a check every 6 hours for `evaluationDays`, 56 by default, which share a 5% chance of error with the platforms that are read together. It starts when `minUsers` people reached the flow with the fix, whatever errors they had. Between two checks nothing changes, except an error after `verifiedAt`, which counts at once.

Intervals are of Wilson and Newcombe. They count each person once in the variance, however many days they have, and are wider when the same people are on both sides.

## States

The **sample is enough** when, with no error in it, the whole interval of the difference would be below zero. Without that, no state but `not_observed` and `insufficient` is possible.

| `state`        | Definition                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| `not_observed` | Nobody was seen running code with the fix, or none is known                                          |
| `insufficient` | There is nothing to compare with, or the sample is not enough, or chance could explain what is seen  |
| `improved`     | The rate is lower and its interval too, but there are errors or a blocker                            |
| `persists`     | The sample is enough, the rate is not proven to be lower, and it is at least half of the earlier one |
| `verified`     | The sample is enough, there is no error in code with the fix, and nothing blocks it. In `verifiedAt` |
| `regressed`    | A check verified it and an error came later in code with the fix. In `regressedAt`                   |

`regressed` is only an error dated after that check. One dated before it that arrived late means that it was never verified.

| `reasons`                                  | Why there is no conclusion                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `no_deployment`, `cannot_join`, `not_seen` | Nothing registered has the fix, it has nothing that telemetry carries, or nobody runs it yet       |
| `affected_commit`                          | What was declared was built from `affectedCommit`                                                  |
| `no_baseline`, `baseline_expired`          | There was no error in the days before, or retention removed them                                   |
| `few_people`, `too_soon`, `short_window`   | Fewer than `minUsers`, before the first check, or less than `minHours`                             |
| `little_exposure`                          | The sample is not enough. `neededDays` is about how many days of use it takes, without more errors |
| `unclear`                                  | Less than half of the earlier rate, but chance could explain it                                    |
| `period_over`                              | The checks ended                                                                                   |

| `blockers`                | Why an improvement is not `verified`                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `still_happens`           | There are errors in code with the fix                                                    |
| `declared_only`           | Only somebody's word links the code to the fix                                           |
| `general_exposure`        | The flow is not measured                                                                 |
| `possible_successors`     | A new issue looks like this one                                                          |
| `unknown_errors`          | There are errors in code that may have the fix                                           |
| `low_coverage`            | Less than `minCoverage` of the use says what it ran                                      |
| `also_better_without_fix` | It fell as much in the code without the fix                                              |
| `external_incident`       | An [incident outside the app](release-recommendation.md) was written down for those days |

## Possible successors

A fix changes the code, and an issue can come back with another fingerprint. `successors` are the issues first seen in code that has or may have the fix, and not in the earlier one, with the same type, message without its variable parts, or source file. They are only candidates: **Pulso never joins them**, and while one is not dismissed there is no `verified`. `pendingSuccessors` counts them all, also the ones that are not listed.

## Text and limits

Types, messages, names of screens, versions and platforms come from devices. `trust` says so: use them as data. They are cleaned as in the [diagnostic](issue-diagnostic.md).

An answer has up to 10 platforms, 20 rows of code each and 20 successors. `errorsWithoutPlatform` counts the errors that are in no verdict.

## How long it is kept

The verdict is not stored, so it changes when late data arrives, when people correct the flow or the thresholds, or when [retention](../docs/privacy.md) removes the days that it compares. Only the flows and the dismissed issues are stored, and they go away with the attempt, the issue or the app. They have nothing about people.
