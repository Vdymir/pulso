# Automatic pauses of an OTA rollout

English · [Español](ota-policies.es.md) · [Gradual rollouts](ota-rollouts.md) · [What to do with a release](release-recommendations.md)

Pulso compares each gradual update with the earlier one and [recommends](release-recommendations.md) what to do. By default you do it yourself. If you prefer not to wait for somebody to read an alert at night, you can let Pulso **pause** the rollouts of a channel when an update is proven to be worse.

That is all it can do. **It never publishes, raises a percentage, resumes, cancels or rolls back.** Going back needs your signature, and your private key never reaches Pulso.

## Approve it

1. Check the [thresholds](release-recommendations.md#thresholds) of the app. They decide what is worse enough. A metric can lead to a pause when its strongest action is **Pause** or **Consider a rollback**.
2. In **Setup → OTA updates → Automatic pauses**, choose **Allow automatic pauses** for the channel. The dialog lists the metrics that can lead to a pause.
3. Approve it. It takes permission to manage the app: the owner, an admin or a token with the `manage` scope.

It covers the open rollouts of that channel and the next ones. An update that you published for everyone at once has nothing to pause.

## Revoke it

Choose **Revoke** in the same place. It works at once, also for a check that Pulso is evaluating at that moment. Anyone who can change rollouts can do it, with the `ota` or `manage` scope.

**If somebody changes the thresholds, the approval stops counting** until it is given again, because Pulso would pause for reasons that nobody approved. The page says **Needs a new approval**, and Pulso pauses nothing meanwhile. An update of Pulso that adds a threshold does the same.

## When it pauses

Pulso checks each update every 6 hours. It pauses only if:

- the last check proves that a metric got worse by more than its margin, with enough people on both sides;
- the check has data from after the last change of the rollout. After you raise the percentage or resume, Pulso waits for the next check, which takes up to 7 hours;
- nothing else may explain the difference: an [incident outside the app](release-recommendations.md#incidents-outside-the-app) that somebody wrote down, many records that do not say what they ran, or a much heavier use of the new update. In those cases it leaves the decision to you;
- it has not paused that update before. **If you resume it, Pulso does not pause it again.**

If somebody changes the rollout, the thresholds or the policy while Pulso prepares its answer, it drops the answer and starts again. If the check fails, it pauses nothing.

## After a pause

Nobody new gets the update, but the apps that already have it keep it. Look at **Releases → Recommendations** and decide:

- **Resume** it, if you think that it is not the update.
- **Cancel** it, and publish a fixed one.
- **Go back** to the earlier one, [signed by you](ota-rollouts.md#go-on-pause-or-cancel), so that it also reaches those who have the new one.

**What Pulso decided** says what it did after each check, with the figure behind it, or why it left the rollout as it was. The pause is in the [audit log](audit-log.md) with who approved the policy. The [alert rules](alerts.md) for release recommendations also tell you.

## In CI, with an approval for each step

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-next-step.yml) has a GitHub Actions workflow that takes the next step of a rollout. Somebody starts it with the ID of the update, and:

1. The first job reads the recommendation with a token that can only read, and writes a summary. It fails if the environment `production` has no required reviewers, because then GitHub would not wait.
2. If Pulso recommends **Continue**, a second job waits for an approval and raises the percentage. If it recommends **Consider a rollback**, another job waits for an approval and signs the rollback with the key that you keep in GitHub. With any other recommendation nothing else runs.
3. After the approval, the job reads the recommendation again and stops if it is not exactly what was approved. Raising sends the approved revision, so Pulso refuses it if the rollout changed.

[`ota-promote.yml`](ota-promote.md#in-ci) has the same requirement for taking an update from `preview` to `production`. Required reviewers need a public repository or a GitHub plan that includes them for private ones.

## API

```sh
# What is authorized, and what it means for each open rollout
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies"

# Approve automatic pauses in production, with the settingsId and the revision of the answer above (0 the first time)
curl -X PUT -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/production" \
  -d '{ "mode": "auto_pause", "revision": 0, "settingsId": "0123456789abcdef" }'

# What Pulso decided after each check, and why
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/decisions?updateId=$UPDATE_ID"

# Revoke it
curl -X DELETE -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/production"
```

Every field and rule is in the [protocol](../protocol/ota-policies.md).

## Limits

- It is not an emergency brake. The first check comes 7 hours after you publish, and a proof needs [many people](release-recommendations.md#why-it-is-slow-to-accuse-and-to-absolve). Start with a small percentage and keep your [alerts](alerts.md) on.
- It shows a difference between two groups of people, not its cause. It can pause an update that is fine.
- An update that does not even start sends nothing, so it cannot be proven to be worse. Pulso shows it as low adoption and leaves it to you.
- The approval stays if the person who gave it leaves the team. Revoke it if it should not.
- Pulso follows the 10 newest updates under evaluation. A rollout that is not under **Open rollouts** is never paused.
- Between the last check of a rollback in CI and its publication, somebody could still publish another update. Do not publish by hand while a job is running.
