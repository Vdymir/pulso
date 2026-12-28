# Gradual rollouts of Expo OTA updates

English · [Español](ota-rollouts.es.md) · [Expo OTA updates](ota.md) · [Promote an update](ota-promote.md)

By default, an update is offered to every installation as soon as you publish it. With `--rollout` you offer it to a percentage first, look at how it goes, and decide each step yourself. Pulso never moves a rollout on its own. If you want, you can let it [pause](ota-policies.md) one that is proven to do worse.

It works with the stock `expo-updates` library, with nothing to add to the app, no Pulso SDK and no analytics.

## Start

Add the first percentage, from 1 to 100, to `ota publish` or [`ota promote`](ota-promote.md):

```sh
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem --rollout 5
```

```text
Published ios 1.0.0 → production: 6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10 (gradual: 5%, active)
Published android 1.0.0 → production: 0b0f4f0e-6a51-4d0c-8f5e-2f9f0a3f7c11 (gradual: 5%, active)
```

Everyone else keeps getting the **stable update**: the newest one that is for everyone in that channel, platform, runtime version and key. If there is none, they keep the bundle of their native build.

Each platform has a rollout of its own, so you can go faster on one of them. `--rollout 100` is the same as leaving it out.

## Go on, pause or cancel

From the dashboard, in **Setup → OTA updates → Gradual rollouts**, or with the CLI. Neither needs the private key, because the signed update does not change:

```sh
npx @vdymirlabs/pulso-cli ota rollout --endpoint https://pulso.example.invalid --app APP_ID \
  --update UPDATE_ID --percentage 25
```

| Option             | What happens                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `--percentage 25`  | Offers it to 25%. 5, 25, 50 and 100 are the usual steps, but any whole number works. It can only grow |
| `--percentage 100` | Offers it to everyone and completes the rollout. It becomes the stable update                         |
| `--pause`          | Nobody new gets it, and everyone is offered the stable update until you resume                        |
| `--resume`         | Continues at the same percentage, with the same installations                                         |
| `--cancel`         | Ends the rollout for good. To try again, publish the fixed export                                     |

**Pausing or cancelling does not undo anything.** Apps only move to newer updates, so the ones that already have it keep it. To bring them back, publish the stable content again with your key, which reaches everyone at once and ends the rollout:

```sh
npx @vdymirlabs/pulso-cli ota rollback --endpoint https://pulso.example.invalid --app APP_ID \
  --to STABLE_UPDATE_ID --private-key ../keys/private-key.pem
```

## Offered is not installed

- **Offered to** is the share of installations that may get the update. You choose it.
- **Seen running it** is what Pulso measures, only from people whose app sends [performance data](performance.md) with consent. See [updates in the dashboard](ota.md#see-updates-in-the-dashboard).

They never match exactly. An installation gets the update when it looks for one, and runs it the next time it starts, so an app that nobody opens stays behind. Give each step enough time before you read the figures.

## How the group is chosen

`expo-updates` creates a random ID on each installation, keeps it on the device and sends it with every request, in the `EAS-Client-ID` header. Pulso mixes it with the ID of the update to get a number from 0 to 100, and compares it with the percentage. So:

- The same installation always gets the same answer, also after it restarts, the phone restarts or the app is updated in the store.
- Whoever is in at 5% stays in at 25%.
- Each update draws its own group, so the first ones are not always the same people. iOS and Android are independent.
- Deleting the app and installing it again creates another ID, which may land in another group.

Pulso uses the ID while it answers, and **does not store it, log it or relate it to analytics**. Small audiences do not split evenly: with 20 installations, 5% may be nobody.

A client that does not send the ID, such as a very old `expo-updates`, gets the update when it reaches 100%.

## Several updates at once

- Only one gradual update can be open, active or paused, for each channel, platform, runtime version and key. Publishing another one fails until you finish or cancel it.
- An update **for everyone** is always accepted, so a fix or a rollback never waits. It ends the open rollout, which is then marked as replaced, and the CLI warns you.
- Two people cannot overwrite each other's decision. Every change names the state that it was based on, and Pulso refuses it if somebody changed the rollout meanwhile. Look at the new state and decide again.
- Repeating the same change is safe. So is repeating an `ota promote`: it does not publish twice or move the percentage.

Changes need the `ota` or `manage` scope, or the owner or an admin in the dashboard, and are in the [audit log](audit-log.md).

## In CI

The workflow of [examples/expo-ota](../examples/expo-ota/.github/workflows/ota-promote.yml) asks for the first percentage when you run it. Take the next steps from the dashboard, or with [ota-next-step.yml](ota-policies.md#in-ci-with-an-approval-for-each-step), which asks for an approval each time.

## Limits

- Steps are manual. Pulso does not schedule them, and only stops a rollout by itself if you [approve automatic pauses](ota-policies.md). [Compare the update](release-comparison.md) with the stable one, among the people seen running each, or see what Pulso [recommends](release-recommendations.md).
- You cannot choose who gets it, by country, version or person. Use another [channel](ota.md#channels) for testers.
- **Do not go back to an earlier version of Pulso with an open rollout**: it does not know about percentages and would offer the update to everyone. Finish or cancel it first, and roll back if you cancelled.
