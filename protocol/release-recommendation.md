# Release recommendations

What to do with a release that is reaching people: `continue`, `observe`, `investigate`, `pause` or `consider_rollback`, with the evidence behind it. Only the server and the dashboard take part: SDKs never call these routes, and nothing changes in what they send. See the [guide](../docs/release-recommendations.md).

A recommendation **never changes a rollout**. Pausing one because of it takes a [policy](ota-policies.md) that somebody approved. It reads a [release comparison](release-comparison.md), the [rollout](ota.md#rollouts) of the update and the incidents that people wrote down. The same data and settings always give the same answer. It describes a difference between two groups of people, never its cause.

## Actions

| `action`            | When                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `continue`          | Nothing got worse, every `required` metric is proven to be within its margin, and there are no doubts                                 |
| `observe`           | Nothing got worse, but that is not proven yet. `reasons` says what is missing                                                         |
| `investigate`       | Something got worse, or seems to, and it is not enough for a stronger action                                                          |
| `pause`             | A metric with `action` `pause` or `rollback` got worse by more than its margin, and the rollout is open (`active` or `paused`)        |
| `consider_rollback` | The same with `action` `rollback`, no known external incident, and an earlier update that passes every check of [Rollback](#rollback) |

Missing data never counts as health. A metric without data is `insufficient`, and a required one keeps the answer from being `continue`.

## Verdicts

Each metric has a `margin`: the worsening that starts to matter. It is a share of people (`points`) for `crashes` and `errors`, and a fraction of the baseline's value (`relative`) for the rest. The verdict depends on where the interval of the difference falls:

| `verdict`      | When                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `harm`         | All of it is beyond the margin. The only verdict that leads past `investigate`                                         |
| `worse`        | All of it is on the bad side of zero, and the difference seen reaches the margin                                       |
| `early_sign`   | A side has too few people, and the ranges of both are already further apart than the margin. Only for shares of people |
| `unclear`      | None of the others                                                                                                     |
| `insufficient` | There is no interval to judge, and `reason` says why, as in a comparison                                               |
| `safe`         | All of it is within the margin                                                                                         |

A metric with several figures (p50 and p95, each screen, each request) takes the first of `harm`, `worse` and `early_sign` that any of them has. It is `safe` only when all of them are.

## Safeguards

- **Repeated evaluations.** Looking at the same figures until something seems wrong finds something sooner or later. So a release has a fixed plan: one check every 6 hours from its start, for `evaluationDays`, each an hour late so that the last batches arrive. Between two checks the answer is the one of the last check, however many times anyone asks. `plan` has `check`, `checks`, `readUntil` and `nextAt`.
- **Many metrics.** The 5% error is divided by the number of planned checks and of evaluated metrics, and inside each metric by its figures (Bonferroni). The intervals are therefore wider than those of a comparison of the same releases.
- **People who ran both.** The two sides are not independent, so the interval of the difference is widened by the most that those people could make them vary together. When they are over `maxSharedUsers` of the smaller side, `conversion`, `activation` and `purchases` lead to `investigate` at most: someone who already bought has no reason to do it again.
- **Settings.** The number of checks and metrics comes from the settings and never from the data. Changing them during a rollout changes its plan, so the audit log keeps the values before and after.

## Doubts

`doubts` lists what makes the figures say less than they seem to. Any of them, except `more_exposure`, keeps the answer from being `continue`.

| Doubt               | Meaning                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `no_baseline`       | Nothing to compare with: it is the first update for everyone on that channel, platform, runtime version and key       |
| `too_soon`          | The first check has not come yet                                                                                      |
| `no_overlap`        | The two releases were never seen in the same period                                                                   |
| `few_users`         | A side has fewer people than `minUsers`                                                                               |
| `short_window`      | Both were in use for less than `minHours`                                                                             |
| `low_coverage`      | Less than `minCoverage` of the records say what they ran. It also limits the action to `investigate`                  |
| `hidden_crashes`    | Crash reports that belong to no share (detached or unplaced) are more for the candidate, by more than the margin      |
| `less_exposure`     | People used the candidate less than half as much, in sessions per person, so there was less time for anything to fail |
| `more_exposure`     | People used it more than twice as much. It also limits the action to `investigate`                                    |
| `low_adoption`      | It was seen on less than a quarter of the share it was offered to. An update that does not start sends nothing        |
| `external_incident` | An incident that somebody wrote down happened meanwhile. `consider_rollback` becomes `pause`                          |
| `period_over`       | The evaluation ended, and nothing after `plan.readUntil` was read                                                     |

`holds` says why the action is not a stronger one: a doubt, `shared_users`, `no_rollback` or `nothing_to_pause`.

`reasons` has objects with a `code`: `signal` (with `metric` and `verdict`), `not_proven` (with `metric`), `within_margins` or a doubt. Clients must accept new values in all these lists.

## Rollback

For an update that Pulso published, `rollback` has the newest earlier one that everyone was offered on the same channel, platform, runtime version and key, with each thing that was checked. `verified` is true only when all of them hold, and `consider_rollback` needs it.

| `check`          | Holds when                                         |
| ---------------- | -------------------------------------------------- |
| `earlier_update` | There is one                                       |
| `compared`       | It is the baseline, so the evidence is about it    |
| `other_content`  | It has another bundle                              |
| `newest`         | Nothing was published after the update to leave    |
| `files`          | Every file of it is on the server                  |
| `certificate`    | The certificate of its key exists and is valid now |
| `updates_on`     | The app serves updates                             |

Pulso cannot check whether the earlier update works with data that the new one saved on the device. That is for a person to decide. A version from a store has nothing to pause or roll back in Pulso, so its action is `investigate` at most.

## External incidents

Outages of a provider, attacks or campaigns can move the figures of both sides or of one. Pulso does not detect them: people write them down, up to 200 per app. **An empty list does not say that nothing happened**, only that nobody wrote it.

## Alerts

An alert rule of kind `release` has `minAction` (`investigate`, `pause` or `consider_rollback`) and the destinations of any other rule, except issue trackers. It looks at the OTA updates of the first route below after each check, and notifies once per update and action, only when the action is more urgent than what it already notified. Nothing is sent when things improve.

## Routes

Admin routes. Unknown fields are refused with 400, so a typo is not missed. Answers have counts and never identities.

| Route                                                   | Permission | Purpose                                                                                                                                                                                                             |
| ------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/release-recommendations`          | `read`     | `settings` and `recommendations`: the newest update of each channel, platform, runtime version and key, while its rollout is open or for `evaluationDays`, against what everyone had before. Up to 10, no rollbacks |
| `POST /api/apps/:appId/release-recommendations`         | `read`     | The same for two chosen releases ([schema](schemas/releaseRecommendation.json)). `since` is the UTC day on which the candidate started, and is only optional for an update that Pulso published. Stores nothing     |
| `GET /api/apps/:appId/release-recommendations/settings` | `read`     | The settings of the app, with their defaults                                                                                                                                                                        |
| `PUT /api/apps/:appId/release-recommendations/settings` | `manage`   | Replaces them ([schema](schemas/recommendationSettings.json)). What is left out goes back to its default                                                                                                            |
| `GET /api/apps/:appId/external-incidents`               | `read`     | `incidents`, newest first                                                                                                                                                                                           |
| `POST /api/apps/:appId/external-incidents`              | `write`    | Adds one ([schema](schemas/externalIncident.json)). 409 over the limit                                                                                                                                              |
| `PUT`, `DELETE /api/apps/:appId/external-incidents/:id` | `write`    | Replaces or deletes one                                                                                                                                                                                             |
