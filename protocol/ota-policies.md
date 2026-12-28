# Rollout policies

What Pulso may do by itself with the [rollouts](ota.md#rollouts) of Expo OTA updates. By default nothing: every channel is `manual`, and Pulso only [recommends](release-recommendation.md). Somebody who manages the app can approve `auto_pause` for a channel. Only the server and the dashboard take part: SDKs never call these routes. See the [guide](../docs/ota-policies.md).

A policy can only pause. It never publishes, raises a percentage, resumes, cancels or rolls back. A rollback needs a signature, and the server never holds a private key.

## Approval

An approval belongs to one app and channel, and to the thresholds that were on screen when it was given.

- `settingsId` names the thresholds of the app (its recommendation settings, with their defaults). An approval must send the one it was decided on, and another one answers 409. When they change later, `inEffect` becomes false and nothing is paused until somebody approves again. A new version of Pulso that adds a setting has the same effect.
- `revision` grows with every approval and revocation. An approval must name the one it was decided on, 0 when the channel has none. A stale one answers 409, so it can never undo a revocation.
- Revoking takes no revision and always wins. It also applies to a check that is being evaluated at that moment.
- Asking for what already is answers 200, changes nothing and is not audited again.
- With thresholds where no metric can lead to a pause, approving answers 409.

## Decisions

Pulso decides once for each check of the [plan](release-recommendation.md#safeguards) of an update, within a minute of it. It pauses when all of this holds:

1. The policy of the channel is in effect, and the rollout is `active`.
2. The recommendation is of the last check, for that update and the current `revision` of its rollout, with the approved thresholds. If anything changed while it was prepared, it is dropped and asked for again.
3. That check read data from after the last change of the rollout. Whoever raised or resumed it already knew what came before.
4. The recommendation is `pause` or `consider_rollback`, because of a metric with the verdict `harm` whose `action` is `pause` or `rollback`.
5. It has none of these doubts: `external_incident`, `low_coverage`, `more_exposure` or `period_over`. They could explain the difference by something other than the update, and only a person can weigh them. The other doubts only hide more problems.
6. No policy has paused that update before. Whoever resumes it has decided, and a new approval does not change that.

The pause, the decision, its audit entry and its notifications are written in one transaction. If the report fails, nothing changes and it is tried again after 15 minutes.

`outcome` is `paused` or `kept`. `reasons` has `regression` when it paused. Otherwise it has `not_recommended` or the doubts of rule 5. `facts` has the main figure of the recommendation, with its interval. Clients must accept new values in these lists.

## State of a rollout

`rollouts` lists the open ones that Pulso evaluates, up to 10 as in the recommendations. A rollout that is not listed is never paused. `automation` says what the policy means for each one:

| `automation`     | Meaning                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `manual`         | Nobody approved a policy for the channel, or it was revoked          |
| `needs_approval` | The thresholds changed after the approval                            |
| `already_paused` | A policy paused this update once, so what happens next is for people |
| `not_active`     | The rollout is paused                                                |
| `not_evaluated`  | Its evaluation is over                                               |
| `armed`          | Pulso may pause it. `nextCheckAt` says when it looks again           |

## Routes

| Route                                           | Permission        | Purpose                                                                                                              |
| ----------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/ota/policies`             | `read`            | `settingsId`, the `metrics` that can lead to a pause, `policies` and `rollouts`                                      |
| `GET /api/apps/:appId/ota/policies/decisions`   | `read`            | `decisions`, the 50 newest ones. `updateId` filters them                                                             |
| `PUT /api/apps/:appId/ota/policies/:channel`    | `manage`          | Approves automatic pauses ([schema](schemas/otaPolicy.json))                                                         |
| `DELETE /api/apps/:appId/ota/policies/:channel` | `ota` or `manage` | Revokes them. Whoever may pause a rollout may also stop Pulso from doing it. 404 when the channel never had a policy |

The audit log has `ota.policy.approve`, `ota.policy.revoke` and `ota.rollout.auto_pause`. The last one has no actor: details hold who approved the policy.

## Alerts

An automatic pause notifies the [alert rules](release-recommendation.md#alerts) of kind `release` once, whatever their `minAction`. The same recommendation is not sent again afterwards.
