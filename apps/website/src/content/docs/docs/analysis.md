---
title: Explore the demo
description: Use FitTrack demo data to build a funnel, read a saved paywall experiment, compare campaigns and acquisition cohorts, and investigate crashes by release.
head:
  - tag: title
    content: "Explore funnels, experiments and crashes | Pulso"
---

Start with the [optional local demo](/docs/#optional-demo), select FitTrack and set the range to 30 days. Your totals may differ from the screenshots.

## Find a drop in conversion

In Funnels, add `app_opened`, `paywall_viewed` and `trial_started` in that order. Choose a 24-hour window and calculate. Compare the share reaching the paywall with the share starting a trial after seeing it. Each question has a different denominator.

Change **no breakdown** to **a breakdown by app version** and calculate again to see whether one release converts worse. Under **Paths**, choose **after** and `paywall_viewed` to see where users go when they do not start a trial. See [Funnels and paths](https://github.com/Vdymir/pulso/blob/main/docs/funnels.md) for open funnels and step filters.

## Evaluate a paywall

In Experiments, open the saved experiment **New paywall**. It compares the `control` and `v2` values of the `new-paywall` flag on `trial_started`, and its planned run has ended, so it shows a verdict.

Read **Expected vs. observed split** first. If exposed users do not split close to the 50/50 weights, the check reports a sample ratio mismatch and the conversion numbers are not reliable until you fix the assignment. Then compare the conversion of each variant and its difference with the control. In the demo, the 95% interval of the difference is entirely above zero, so the verdict is **A variant converts better**. The interval of revenue per user still includes zero: `v2` starts more trials, but the data does not show yet that it earns more.

Under **Guardrails**, check that `v2` does not make crashes, non-fatal errors, startup or screen-load latency, or refunds worse. A flagged guardrail is a reason to investigate even when the goal improves. To try another flag or goal without saving an experiment, open **Compare any two groups** below the list. See [Experiments](https://github.com/Vdymir/pulso/blob/main/docs/experiments.md) for the verdict rules and the SDK calls that record exposures.

## Compare campaigns

In Attribution, keep **new users, by their first campaign**, enter `trial_started` as the conversion event and apply. The table shows where new users came from. Below it, **Conversion and revenue by campaign** shows, for each source, medium and campaign, how many of those users started a trial within 30 days, with a 95% interval, the difference with all new users, and their net revenue in the same window.

In the last 30 days most new users came from the `spring_launch` campaign. Rows with fewer than 30 users are marked **small sample**: their interval is too wide to rank them against the others. Switch to **sessions, by the campaign in them** to credit each session to its own campaign. Its default window is the same session, and demo purchases start as free trials, so choose a longer window to see revenue. The table describes what happened after each campaign, not what the campaign caused. See [Campaign attribution](https://github.com/Vdymir/pulso/blob/main/docs/attribution.md) for the windows and rules.

## Compare acquisition cohorts

In Revenue, find **LTV by cohort**. Each row is a group of users by the week they were first seen, and each column the net revenue per user by that day: D0 is the first 24 hours, D7 the first 8 days, and so on. Hatched cells are incomplete because some users in the group have not reached that day yet.

Compare groups on the same day mark rather than on ARPU, because older groups have had more time to pay. Group by first-seen month for a steadier view, or by first platform to compare iOS and Android. See [Revenue](https://github.com/Vdymir/pulso/blob/main/docs/revenue.md#ltv-by-cohort) for the definitions.

## Investigate a release

Open Errors, select an issue and compare its first and latest affected releases. Check the stack trace and paying users before prioritizing a fix. In Performance, compare startup p75 over complete days. The dotted segment represents a partial day.
