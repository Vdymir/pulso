# Compare two releases

English · [Español](release-comparison.es.md) · [Release health](release-health.md) · [Gradual rollouts](ota-rollouts.md)

Put two versions, builds, OTA updates, releases or deployments side by side and see what was different: crashes, errors, startup, screens, requests, conversion, activation, funnels and purchases. Every figure comes with the people behind it and how sure it is.

**It shows a difference, not its cause.** Nobody gets a release at random: people who update early are often the most active ones, or have newer phones. To prove a cause, run an [experiment](experiments.md). For a decision about an update that is reaching people, see its [recommendation](release-recommendations.md).

## Compare

Open **Stability → Releases → Compare two**. It starts with the newest release that was seen against the most used one. Change what you need and choose **Compare**:

- **Compare by**: app version, OTA update, build number, or the [release and deployment IDs](deployment-context.md) that your app sends. A single platform at a time, because each release has another mix of them.
- **Dates**: _while both were in use_ reads the same days for both, which is the fairest comparison. _Separate dates for each_ is for releases that never coincided. Then seasons, campaigns and anything else that changed are in the difference too.
- **Who and what to measure**: only new people or only those who already used the app, an environment, a channel or a runtime. Here you also choose the events for conversion, activation and a funnel.

SDKs need no changes. A release appears once people with analytics consent use it.

## Who is on each side

A person is on a side when a session, event or measurement of theirs **says it ran that release**.

- **Offered is not seen.** A [rollout](ota-rollouts.md#offered-is-not-installed) at 25% does not put 25% of people on the new side. The table shows both figures apart, and the percentage is the one of today.
- **Updated in between?** They are on both sides, each time with what they did there. Leaving them out would keep only the people who never update on the old side.
- **Unknown stays unknown.** Records that do not say their release are counted under the table and are on neither side.

## Read the result

Each side shows its value, the range where the real one probably is, and how many people it comes from.

| Observed                | What it means                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Worse**, **Better**   | The whole range of the difference is on one side of zero. Times also have to change by at least 5%         |
| **No clear difference** | The range includes zero. It does not mean that they are equal: a wide range means that you do not know yet |
| **Not enough evidence** | Too few people (100 on each side, or 30 for times), no data, or it is too soon. The reason is beside it    |

Ranges are at 95%, so once in a while a difference looks clear by chance, more so if you look every day until you find one.

## What each figure counts

| Figure     | How it is measured                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crashes    | People with a crash linked to a session. Crash reports without one, such as native crashes sent on the next launch, are counted below the table and are in no percentage                                             |
| Errors     | People with an error that did not close the app                                                                                                                                                                      |
| Speed      | p50 and p95 of cold app starts, and of the 10 screens and 10 requests with the most measurements. App starts are only compared when both sides count from the same moment                                            |
| Conversion | People who did the event within 24 hours, or the time you choose, of their first record on that release, and on that same release                                                                                    |
| Activation | The same for new people, from their first session                                                                                                                                                                    |
| Funnel     | People who reached each step on the same release, out of those who took the first one                                                                                                                                |
| Purchases  | People with a first payment in production in that time. The store does not say which release sold it, so it goes to what the buyer was last seen running. Trials and renewals do not count, and there are no amounts |

Only people whose whole follow-up time has passed are in these percentages, so the new release does not look worse just for being new.

## API

Members and tokens with the `read` permission get the same data. It only reads, and it answers with counts, never with people:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-comparison" -d '{
    "platform": "ios",
    "baseline": { "appVersion": "2.3.0" },
    "candidate": { "appVersion": "2.4.0" },
    "window": { "mode": "concurrent", "days": 14 },
    "conversion": "checkout_completed"
  }'
```

`GET /api/apps/$APP_ID/release-comparison/options?days=30` lists the releases you can compare. Every field and method is in the [protocol](../protocol/release-comparison.md).

## Limits

- People who do not share crash reports look the same as people without crashes. Compare both sides' share with care if you changed how you ask for [consent](privacy.md).
- Someone whose old sessions were already [deleted by age](stored-data.md) counts as new.
- A country or a saved [cohort](cohorts.md) cannot narrow a comparison yet.
- Comparisons are not saved or repeated on their own. For a warning when an update does worse, use [recommendations](release-recommendations.md#alerts).
