---
title: Explore the demo
description: Use FitTrack demo data to build a funnel, evaluate a paywall experiment and investigate crashes by release.
---

Start with the [optional local demo](/docs/#optional-demo), select FitTrack and set the range to 30 days. Your totals may differ from the screenshots.

## Find a drop in conversion

In Funnels, add `app_opened`, `paywall_viewed` and `trial_started` in that order. Choose a 24-hour window and calculate. Compare the share reaching the paywall with the share starting a trial after seeing it. Each question has a different denominator.

Set **Breakdown** to App version and calculate again to see whether one release converts worse. Under **Paths**, choose After and `paywall_viewed` to see where users go when they do not start a trial. See [Funnels and paths](https://github.com/Vdymir/pulso/blob/main/docs/funnels.md) for open funnels and step filters.

## Evaluate a paywall

In Experiments, enter `new-paywall` and `trial_started`. Compare the conversion rates after exposure. If the confidence interval for the difference includes zero, the observed lift alone does not establish a winner.

## Investigate a release

Open Errors, select an issue and compare its first and latest affected releases. Check the stack trace and paying users before prioritizing a fix. In Performance, compare startup p75 over complete days. The dotted segment represents a partial day.
