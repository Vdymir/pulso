# What to do with a release

English · [Español](release-recommendations.es.md) · [Compare two releases](release-comparison.md) · [Gradual rollouts](ota-rollouts.md)

While an OTA update reaches people, Pulso compares it with the one that everyone had before and recommends one of five things, with its reasons. **A recommendation changes nothing.** Pausing, raising or rolling back is your decision, unless you approve [automatic pauses](ota-policies.md) for a channel.

| Recommendation          | What it means                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Continue**            | The metrics you marked as needed are proven to be within their margin, nothing else got worse and there are no doubts |
| **Observe**             | Nothing got worse, but there is not enough data to say that it is fine                                                |
| **Investigate**         | Something got worse, or seems to. Find out why before you offer it to more people                                     |
| **Pause**               | An important metric got worse by more than its margin                                                                 |
| **Consider a rollback** | The same with a serious one, such as crashes, and there is an earlier update that Pulso verified                      |

Missing data is never good news. An app that does not report crashes gets **Observe**, not **Continue**.

## See them

Open **Stability → Releases → Recommendations**. The newest update of each channel, platform and runtime appears for 14 days, and while its rollout is open. Each one says why, what holds back a stronger action, the evidence of each metric and whether you can go back.

For versions from a store, choose them under **Two other releases** with the day the new one started. Pulso cannot pause or roll back a store, so it recommends **Investigate** at most.

SDKs need no changes. A person counts when they gave analytics consent and are seen running the update, as in a [comparison](release-comparison.md#who-is-on-each-side).

## Why it is slow to accuse, and to absolve

- **It does not look all the time.** If you look every hour until something seems wrong, something will. Each update has a fixed plan of one check every 6 hours, and the chance of a false alarm is shared among all of them. Between two checks the answer does not change, however often you reload.
- **It counts every metric.** The more you watch, the more evidence each one needs. Turn off those you would not act on.
- **Clear is not the same as important.** Each metric has a margin. A real difference below it does not matter, and a big one that is not proven only leads to **Investigate**.
- **The same people on both sides.** Someone who updated in between is in both. Pulso widens the ranges for that, and does not trust conversion or purchases when most people ran both.

So it needs people. With the default thresholds, proving that crashes did not grow by more than half a point takes about 12,000 people on each side when 1% of them have a crash, and about 4,000 when it is 0.2%. A clear problem needs far fewer: about 2,600 on each side for going from 1% to 3%, and 800 from 1% to 5%. A small app will often see **Observe**. If that does not help you, raise the margin of crashes or shorten the evaluation.

## Thresholds

People who can manage the app change them with **Change thresholds**. Every change is in the [audit log](audit-log.md) with the values before and after, because changing the rules during a rollout changes its answer.

| Setting                      | Default | What it does                                                                         |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------ |
| Evaluate each release for    | 14 days | Fewer days are fewer checks, and each one needs less evidence                        |
| People on each side          | 200     | With fewer, only an obvious difference is mentioned, as an early sign to investigate |
| Hours before **Continue**    | 24 h    | So that it covers a whole day at least                                               |
| Records with a known release | 90%     | Below it, the most it recommends is **Investigate**                                  |
| People who ran both          | 50%     | Above it, conversion, activation and purchases lead to **Investigate** at most       |
| Follow each person for       | 24 h    | How long conversion, activation and purchases have to happen                         |

Each metric has the worsening that matters, the strongest action it can lead to and whether it is needed to continue:

| Metric                            | Margin              | At most             | Needed to continue |
| --------------------------------- | ------------------- | ------------------- | ------------------ |
| People with a crash               | 0.5 points          | Consider a rollback | Yes                |
| People with another error         | 3 points            | Pause               | No                 |
| App start                         | 20% of the baseline | Pause               | No                 |
| Screens and requests              | 30% of the baseline | Investigate         | No                 |
| Conversion, activation, purchases | 10% of the baseline | Pause               | No                 |

Conversion and activation are only measured once you choose their events.

## Going back

Pulso only suggests a rollback after checking that there is an earlier update for everyone on the same channel, platform, runtime and key, that it is the one compared, that its content is different, that nothing newer was published, that all its files are on the server, that its certificate is valid and that the app serves updates. If anything fails, you see which one, and the recommendation stays at **Pause**.

**Pulso cannot tell whether the earlier update works with data that the new one saved on the device.** Check that yourself. Then prepare the command in **OTA updates**: it is [signed on your side](ota.md), never in Pulso.

## Incidents outside the app

If your payment provider goes down in the middle of a rollout, the new update may look guilty. Write it down under **Incidents outside the app**, with its dates and platform. While one coincides with the evaluation, Pulso does not suggest a rollback or **Continue**.

Pulso does not detect these incidents yet. An empty list means that nobody wrote one, not that nothing happened.

## Alerts

Create a [rule](alerts.md) of the kind **Release recommendation** and choose from which recommendation you want to know. You get one notification for each update and recommendation, and another one only if it becomes more urgent. There is none when things improve, so check the page before you raise the percentage. If a policy [pauses a rollout](ota-policies.md), you are told that instead, whatever the recommendation of the rule.

## API

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-recommendations"
```

To evaluate two releases of your choice:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-recommendations" -d '{
    "platform": "ios",
    "baseline": { "appVersion": "2.3.0" },
    "candidate": { "appVersion": "2.4.0" },
    "since": "2026-12-20"
  }'
```

Both only read, with the `read` permission. Every field, setting and method is in the [protocol](../protocol/release-recommendation.md).

## Limits

- It describes a difference between two groups of people, not its cause. People who update first are not like the rest.
- People who do not share crash reports look the same as people without crashes.
- The failure rate of requests has no range yet, so it is in comparisons but not here.
- Data that arrives more than an hour after a check counts in the next one, and can change the figures of an earlier period.
- Right after you raise a percentage, few people may be seen running the update for what it is offered to. It takes them some time to get it.
