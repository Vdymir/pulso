# Regression test for an issue

English · [Español](issue-regression.es.md) · [Reproduce an issue](issue-reproduction.md) · [Code of an issue](issue-checkout.md) · [Link the fix](issue-fixes.md)

`pulso regression` turns a [confirmed reproduction](issue-reproduction.md) of an Expo app into a test for [E2E](https://e2e.com/), and checks that this test **fails without the fix and passes with it**. You install E2E and run the test: the command only **writes and reads files**, and needs no server.

## What you need

- `reproduction.json`, confirmed, and the [checkout](issue-checkout.md) that it was made with.
- A clone of the same repository at the commit with the fix.
- Node 24.8 or newer, or 22.22.3 or newer of Node 22, for E2E. The Pulso CLI does not need it.
- A simulator, an emulator or a phone, as for the reproduction.

> **It runs code.** The app, the test and the packages of E2E run with your permissions. **E2E also sends usage data** to `eu.i.posthog.com` unless you set `E2E_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`, as the commands here do. See [its telemetry page](https://e2e.com/docs/telemetry). These tests need no account, API key or model.

## 1. Create the test

```sh
npx @vdymirlabs/pulso-cli regression create --file reproduction.json --out ./regression-8f464cc --expect-text "Paid 40"
```

`--expect-text` is a text that the screen shows **when the app works**. The command makes a folder, which must be new and outside of the code:

```ts
import { test } from "@e2e-dev/mobile";
import { expect } from "e2e";

test("issue ISSUE_ID does not happen again", async ({ app, device, screen }) => {
  await app.open();
  await device.locator('role="button" label="Remove discount" || label="Remove discount"').tap();
  await device.locator('label="No discount"').first().waitFor({ state: "visible", timeout: 5000 });
  await device.locator('role="button" label="Pay" || label="Pay"').tap();
  // Step 5 waited for the error of the issue, which is not what should happen.
  // What should happen: "It shows the total"
  await expect(screen.getByText("Paid 40")).toBeVisible();
});
```

Without `--expect-text`, write that last line yourself: only you know what should happen. Use `expect` with something of the screen. `expect(1).toBe(1)` proves nothing and does not count.

**What is translated.** Of the steps that Agent Device recorded, `open --relaunch`, `press`, `click`, `fill` and `wait` with a selector. The rest is not guessed: steps written by hand, coordinates, other actions and hidden values become a line that throws `PULSO_UNFINISHED`, with the step. Replace each one. Until then the test fails, and `record` refuses it. For steps written by hand, say also which app it is with `--bundle-id com.example.shop`.

## 2. Run it on both versions

The command prints these steps with your folder and device. Install E2E there:

```sh
cd regression-8f464cc && npm install
```

Open the app of the **affected** commit, with Metro and the build of the checkout as in [`pulso reproduce plan`](issue-reproduction.md#1-get-the-steps). The test has to fail:

```sh
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run '--device=iPhone 18 Pro' --output before
```

Stop that Metro, and do the same with the clone of the **fixed** commit: install its dependencies, start Metro and build the app. Now it has to pass:

```sh
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run '--device=iPhone 18 Pro' --output after
```

- **Keep `--device`.** Without it, E2E takes any device that is on.
- **Do not touch the test between the two runs**, not even its format. If you change it, run both again.
- When you finish, `npx agent-device daemon stop` in that folder stops the process that E2E leaves running.

## 3. Record the proof

```sh
npx @vdymirlabs/pulso-cli regression record --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file reproduction.json \
  --kit regression-8f464cc --before regression-8f464cc/before/report.json --after regression-8f464cc/after/report.json \
  --fixed ../shop-fixed --commit 1260a06000000000000000000000000000000000 --out regression.json
```

`--fixed` is the clone, not a worktree, and `--commit` the full SHA of the fix, which has to be checked out there.

```text
Proven: the test fails without the fix and passes with it
  YES the affected code is the one of its commit
  YES the fixed code is the one of its commit
  YES same test, configuration and tools in both runs
  YES same platform as the reproduction
  YES it failed on the affected code because of the issue
  YES it passed on the fixed code
```

## What proven means

The exit code of E2E is not enough: 0 also means skipped or flaky, and 1 also that the app never loaded. Pulso reads its reports, and `result.proven` is `true` only if every check passes:

| `checks`          | `pass` when                                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `affected-source` | The checkout has the files of its commit, as in a [reproduction](issue-reproduction.md#what-confirmed-means)                                                                                                      |
| `fixed-source`    | The same for the clone and `--commit`                                                                                                                                                                             |
| `test`            | Both reports have the hash that the test and its configuration have now, with the same versions of E2E                                                                                                            |
| `platform`        | Both runs were on the platform of the reproduction                                                                                                                                                                |
| `before`          | One attempt that failed in an `expect` of the test after the app had responded, or with the error of the issue on the screen. A test that looks for that error, instead of for what should happen, does not count |
| `after`           | One attempt that passed, with the same `expect` that failed before                                                                                                                                                |

Skipped, flaky, retried, interrupted or partial runs, those with a model and those marked with `test.fail` prove nothing. Each check that fails has its `reason`.

**Pulso cannot see everything.** `declared` lists what only you know: that the app of each run was built from its commit, and that nobody edited the reports. It is also one run of each: it does not show that the test is always stable. And it **does not say that the issue is fixed in production**.

| Exit code | Meaning                                                            |
| --------- | ------------------------------------------------------------------ |
| 0         | Created, or recorded and proven                                    |
| 1         | Wrong flags, or a file that cannot be read                         |
| 2         | Refused: not confirmed, not finished, or files of different issues |
| 3         | Recorded, but it does not prove the fix                            |

## The record

```json
{
  "format": "pulso.issue-regression",
  "version": 1,
  "issue": { "id": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID", "reproductionSha256": "…" },
  "platform": "ios",
  "test": { "file": "tests/regression.e2e.ts", "sha256": "…" },
  "tool": { "name": "e2e", "version": "0.26.1", "engine": "mobile", "engineVersion": "0.13.1" },
  "before": {
    "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
    "failure": { "code": "ASSERTION_FAILED", "line": 11, "locator": "getByText(\"Paid 40\")", "sameError": true }
  },
  "after": { "commitSha": "1260a06000000000000000000000000000000000", "assertions": 1 },
  "result": { "proven": true }
}
```

Its texts are cut and cleaned as in a [reproduction](issue-reproduction.md#before-you-share-it), but **read it before you share it**. The test has texts of your app too, so read it before you commit it. The screenshots, screens and traces of E2E stay in `before` and `after`: they are not cleaned, and the `.gitignore` of the folder leaves them out.

To keep the test, copy the folder to your repository, without `node_modules`. [`examples/issue-regression`](../examples/issue-regression) has one for the sample app. To see the result on the page of the issue, [link it with its pull request](issue-fixes.md).

## Limits

- Only Expo apps on iOS and Android, on your own devices.
- Tested with `e2e` 0.26.1 and `@e2e-dev/mobile` 0.13.1, the versions that the folder asks for, on an iOS 27.2 simulator and an Android 15 emulator, with development builds.
- E2E uses its own version of Agent Device, 0.21.45, and is stricter: a tap whose selector finds several elements fails. Make the selector more exact.
- The test must be a single file that only imports `e2e` and `@e2e-dev/mobile`, because the hash covers nothing else.
