# Experiments

English · [Español](experiments.es.md) · [Integrations](integrations.md)

An experiment in Pulso is a feature flag whose values are variants, an **exposure** event each time a user really sees a variant, and a goal event that counts as a conversion. Open **Experiments** in an app to save an experiment, follow how exposed users split across variants, and read a verdict that waits until the data is mature.

Pulso stores only the experiment definition. Results are computed from the events each time you open the experiment, so they follow new data, retention settings and user erasure.

## Exposures

An exposure is a `track` event named `experiment_exposure` with two properties:

```json
{ "kind": "track", "name": "experiment_exposure", "props": { "experiment": "paywall_v2", "variant": "v2" } }
```

`experiment` is the flag key and `variant` the flag value the user got, as a string. Every SDK records it for you when you ask for the experiment's variant. A user joins an experiment at their **first exposure** inside the run and stays in that variant for the whole analysis, even if they later see another one (they are counted as `crossovers`). Exposures without a user (no user ID and no anonymous ID) are ignored.

Ask for the variant where the user actually sees the difference, not when the app starts: users who never reach the paywall should not be in a paywall experiment.

## Set up the flag

1. In **Flags**, create a **string** flag, for example `paywall_v2`, with the control value as its default (`control`) and a rollout for the alternative (`v2` at 50%). Use a new key for each experiment, or a run start when you reuse one.
2. Avoid flag rules for an experiment flag. Rules decide the value before the rollout, so they change the split the experiment expects.
3. Do not set the experiment flag in local defaults or simulate it in the debugger: only values assigned by the server count as exposures.

## Record exposures on every platform

Each call returns the variant, or nothing while flags have not loaded, and records `experiment_exposure` the first time it returns a given variant. The native SDKs only treat **string** flags as experiments.

React and React Native (`@vdymirlabs/pulso-experiments`, also exported as `@vdymirlabs/pulso/experiments`):

```tsx
import { useExperiment } from "@vdymirlabs/pulso-experiments";

function Paywall() {
  const variant = useExperiment("paywall_v2"); // undefined until flags load; records the exposure once per session
  if (variant === undefined) return null;
  return variant === "v2" ? <NewPaywall /> : <ClassicPaywall />;
}
```

Swift:

```swift
try await client.refreshFlags()
let variant = await client.experiment("paywall_v2") // String?
```

Android (Kotlin):

```kotlin
client.refreshFlags().get()
val variant = client.experiment("paywall_v2").get() // String?, call off the main thread
```

Flutter:

```dart
await client.refreshFlags();
final variant = client.experiment('paywall_v2'); // String?
```

Kotlin Multiplatform:

```kotlin
pulso.refreshFlags()
val variant = pulso.experiment("paywall_v2") // String?
```

Then track the goal event (for example `purchase_completed`) wherever it happens, with `track` on any platform.

## Save the experiment

In **Experiments**, select **New experiment** and fill in:

| Field                 | Meaning                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name and hypothesis   | What you are testing and what you expect. The hypothesis is optional.                                                                                                                    |
| Flag key              | The `experiment` property of the exposures.                                                                                                                                              |
| Variants and weights  | Each flag value and the share of users it should get. Weights are relative (50/50 or 1/1). Picking a flag with a rollout fills them in from it, and so does leaving them out in the API. |
| Control               | The variant every other one is compared with. From a flag rollout it is the flag's default value.                                                                                        |
| Goal event            | The `track` event that counts as a conversion.                                                                                                                                           |
| Conversion window     | Optional. Count conversions and revenue only this many hours after each user's first exposure.                                                                                           |
| Planned start and end | Optional. Exposures before the start are ignored, so a reused key starts a fresh cohort. Decide the end before you look at the results.                                                  |
| Status                | `draft`, `running` or `stopped`.                                                                                                                                                         |

Without a planned start, the run starts when the experiment first becomes `running`. It ends at the planned end or when you stop it, whichever comes first. Stopping and resuming continues the same run.

## Read the results

The experiment page shows, for each variant:

- **Converted / exposed**: users who triggered the goal after their first exposure, out of users exposed in the run.
- **Conversion** with its 95% Wilson interval.
- **Difference vs. control** in percentage points (pp) with a 95% Newcombe interval. A difference of +2.00 pp means 12% against 10%.
- **Revenue per user** from production RevenueCat purchases, refunds included.

Below it, **Expected vs. observed split** compares exposed users with the weights.

### Sample ratio mismatch (SRM)

If assignment works, exposed users split close to the weights. Pulso runs a chi-square goodness-of-fit test of the exposed users per variant against the expected weights. When its p-value is **below 0.001**, the split is a sample ratio mismatch: something sends users unevenly, or records exposures unevenly, so the conversion numbers are biased in an unknown direction. Typical causes are flag rules that override the rollout, a variant that crashes or loads slower before the exposure is sent, exposures recorded in different places per variant, or a key reused without a run start.

- The threshold is strict on purpose. The check runs every time you open the experiment, and a looser one would raise false alarms on healthy experiments.
- The test needs at least 5 expected users in every variant. Before that the split is shown but not checked.
- Exposures whose value is not one of the variants are listed apart and left out of the test.

### Verdict

Pulso never declares a winner on immature data. The verdict is decided by these rules, in order:

1. **`srm`**: the split check ran and failed (p < 0.001). Nothing else is concluded until you fix the cause and start a new run.
2. **`collecting`**: any of these is true:
   - the experiment has not started (a draft, or no run start);
   - a variant has fewer than **100** exposed users;
   - the run has lasted less than **7 days**, so it may miss weekly patterns;
   - it is still `running` and its planned end has not passed.
3. **`better`**: for at least one variant the 95% interval of the difference with the control is entirely above zero. The variant with the highest conversion among those is the `winner`.
4. **`worse`**: no variant is better and at least one interval is entirely below zero.
5. **`inconclusive`**: every interval includes zero. Any real difference is smaller than this run can detect.

Each verdict comes with reasons, such as which variants are still under 100 users. An experiment stopped before its planned end gets a verdict but also the `stopped_early` reason: stopping when a difference first shows up overstates it. The intervals assume random assignment and a fixed horizon, with no correction for several variants or repeated looks, so prefer one variant against the control and a planned end.

## Quick comparison

Below the list of saved experiments, **Quick comparison** compares any flag without saving it. It has the same conversion and revenue numbers but no expected split, no SRM check and no verdict. It uses `GET /api/apps/:appId/experiments?key=&goal=&start=&end=&windowHours=&control=`, which keeps its earlier behavior.

## API

All routes belong to one app and follow the dashboard's access rules: anyone who can read the app can list experiments and read their results; creating, editing and deleting needs the `write` permission (editors, admins, and API tokens with the `write` scope). An app outside the caller's reach answers 404.

| Method and path                                                | Permission | Returns                                                                               |
| -------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/experiments/saved`                       | read       | `{ "experiments": [...] }`, newest first                                              |
| `GET /api/apps/:appId/experiments/saved/:experimentId`         | read       | One experiment                                                                        |
| `GET /api/apps/:appId/experiments/saved/:experimentId/results` | read       | Variants, split check and verdict. `days` (default 30) bounds a draft without a start |
| `POST /api/apps/:appId/experiments/saved`                      | write      | The new experiment (201). 409 if the name is taken                                    |
| `PUT /api/apps/:appId/experiments/saved/:experimentId`         | write      | The updated experiment. Change `status` to start, stop or resume it                   |
| `DELETE /api/apps/:appId/experiments/saved/:experimentId`      | write      | 204. The flag and the exposure events stay                                            |

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.com/api/apps/$APP_ID/experiments/saved" \
  -d '{"key":"paywall_v2","name":"Cheaper first month","goal":"purchase_completed","status":"running","end":1767225600000}'
```

The body takes `key`, `name`, `goal`, and optionally `hypothesis`, `control`, `variants` (`[{ "name": "v2", "weight": 50 }]`, 2 to 10), `windowHours`, `start` and `end` (epoch milliseconds) and `status` (`draft` by default). Without `variants` they come from the flag's rollout; if the flag has none, the request answers 400. An invalid body answers 400 with `error: "Invalid experiment"` and a `detail` that names the first wrong field. An experiment also has `id`, `startedAt` and `stoppedAt` (set by the server when the status changes), `createdBy`, `createdAt` and `updatedAt`.

Results look like this (shortened):

```json
{
  "experiment": { "id": "Xb3…", "key": "paywall_v2", "control": "control", "status": "running", "…": "…" },
  "run": {
    "start": 1765000000000,
    "end": null,
    "elapsedDays": 12.4,
    "minDays": 7,
    "minUsersPerArm": 100,
    "computedAt": 1766070000000
  },
  "arms": [
    {
      "variant": "control",
      "users": 1210,
      "converted": 121,
      "rate": 0.1,
      "low": 0.084,
      "high": 0.118,
      "isControl": true,
      "vsControl": null,
      "…": "…"
    },
    {
      "variant": "v2",
      "users": 1190,
      "converted": 155,
      "rate": 0.13,
      "isControl": false,
      "vsControl": { "control": "control", "difference": 0.03, "low": 0.0045, "high": 0.0556, "significant": true, "…": "…" }
    }
  ],
  "srm": {
    "checked": true,
    "threshold": 0.001,
    "users": 2400,
    "chiSquare": 0.17,
    "degreesOfFreedom": 1,
    "pValue": 0.68,
    "mismatch": false,
    "variants": [
      { "variant": "control", "users": 1210, "expectedUsers": 1200, "expectedShare": 0.5, "observedShare": 0.504 },
      "…"
    ],
    "unexpected": []
  },
  "verdict": { "state": "better", "reasons": [], "winner": "v2", "variants": { "v2": "better" } }
}
```

`verdict.reasons` can hold `not_started`, `few_users`, `too_short`, `before_planned_end`, `srm`, `srm_unchecked`, `unexpected_variants` and `stopped_early`. `verdict.variants` is empty until the verdict is `better`, `worse` or `inconclusive`.

## Limits and audit

- Up to 200 saved experiments per app and 10 variants per experiment.
- Results read the app's exposure events for the run, as the quick comparison does, so opening an experiment costs about the same as one comparison.
- Creating, changing and deleting experiments is recorded in the [audit log](../SECURITY.md#audit-log-and-security-center) as `experiment.create`, `experiment.update` and `experiment.delete`, with the name, flag key, goal, status (and the previous status when it changes) and the number of variants.
