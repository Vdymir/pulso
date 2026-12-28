# Reproduce an issue

English · [Español](issue-reproduction.es.md) · [Issue diagnostics](issue-diagnostics.md) · [Code of an issue](issue-checkout.md) · [Regression test](issue-regression.md)

`pulso reproduce` helps you see an error happen again in an Expo app, on a simulator, an emulator or a phone, and keeps a record of what came out. You run the app: the command **prints steps and reads files**, needs no server, and never installs, builds or runs anything. Neither does your Pulso server.

## What you need

- The [diagnostic](issue-diagnostics.md) of the issue, and its [checkout](issue-checkout.md) made from that same file.
- An app with Expo, and what it needs to be built: Xcode for iOS, or the Android SDK.
- Optional: [Agent Device](https://agent-device.dev/), an open source command line tool that moves the app and records the steps. Install it yourself with `npm install -g agent-device`, and check it with `agent-device doctor`. Without it, do the steps by hand.

> **It runs code.** Installing dependencies and opening the app execute code of that commit with your permissions. If you do not trust it, use a virtual machine or a computer without secrets. Do not leave `PULSO_API_TOKEN` in that terminal.

## 1. Get the steps

```sh
npx @vdymirlabs/pulso-cli reproduce plan --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file diagnostic.json
```

It says which error to look for, what the person did before it, and the commands for that project: how to install the versions of its lockfile, start Metro and build the app. `--platform` chooses another platform than the one of the error, `--project apps/mobile` the folder of the app in a monorepo, and `--json` is for agents.

What the person did comes from the app, so read it as a clue. It is never part of a command.

On Android, the plan starts Metro as Expo does by default, which other devices of your network can reach. Emulators cannot open one that only listens on `localhost`.

## 2. Make it happen

**With Agent Device**, on iOS or Android. `--save-script` records the steps while you do them:

```sh
agent-device open com.example.shop --platform ios --relaunch --save-script=./steps.ad
agent-device snapshot -i
agent-device press 'role=button label="Remove discount"' --settle
agent-device press 'role=button label="Pay"' --settle
agent-device snapshot --force-full > screen.txt
agent-device screenshot error.png
agent-device close
```

`snapshot -i` lists what is on the screen, with the text to use in `press`. The script is written by `close`. Do not type real passwords: use test accounts, and `fill 'id="password"' "$AD_VAR_PASSWORD" --record-as PASSWORD` to keep the value out of the script.

**By hand.** Write the steps in a text file, one on each line. When the error screen of React Native appears, select **Copy** and paste the text in `screen.txt`.

You need that screen: the log of Metro says which error it was, but usually not where.

## 3. Record what came out

```sh
npx @vdymirlabs/pulso-cli reproduce record --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file diagnostic.json \
  --platform ios --outcome reproduced \
  --expected "It shows the total" --actual "The app fails when you pay without a discount" \
  --steps steps.ad --agent-device "$(agent-device --version)" \
  --log metro.log --screen screen.txt --screenshot error.png --out reproduction.json
```

For steps written by hand, leave out `--agent-device`, and say where it was with `--device "Pixel 9"`.

```text
Reproduced and confirmed
  YES the code is the one of the commit
  YES same platform
  YES same error in the log
  YES same line of code
Saved in reproduction.json
```

| `--outcome`      | When                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `reproduced`     | You saw the error                                                                                |
| `not-reproduced` | You did the steps and it did not fail. It does not prove that it is fixed                        |
| `blocked`        | You could not try, for example without a test account. It only needs `--actual`, with the reason |

## What confirmed means

You say that it happened, and Pulso compares the files. `result.confirmed` is `true` only if everything matches:

| `checks`   | `pass` when                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`   | The files are the ones of the commit, which has a lockfile. The `ios` and `android` folders that Expo generates do not count as changes, nor do the two scripts that it rewrites in `package.json` |
| `platform` | It is the platform of the error                                                                                                                                                                    |
| `error`    | The log has the type and the message of the error                                                                                                                                                  |
| `frame`    | The log or the screen names the same file and line                                                                                                                                                 |

Otherwise the check is `fail`, or `unknown` when there is nothing to compare, and the command exits with 3. The record is still useful: it is what you say, without proof. If `frame` is always `unknown`, [upload source maps](integrations.md) so that the diagnostic names your files.

It confirms that the error happened again, **not its cause**: what the diagnostic infers is still to be proven. It also trusts you: nothing shows that the log is of this run, or that the code did not change and come back.

| Exit code | Meaning                                                               |
| --------- | --------------------------------------------------------------------- |
| 0         | Recorded: confirmed, not reproduced or blocked                        |
| 1         | Wrong flags, or a file that cannot be read                            |
| 2         | Refused: the files do not belong together, or contradict what you say |
| 3         | Recorded as reproduced, but not confirmed                             |

## The record

`reproduction.json` joins the diagnostic, the revision and the result:

```json
{
  "format": "pulso.issue-reproduction",
  "version": 1,
  "issue": { "id": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID", "diagnosticSha256": "…", "error": { "type": "TypeError" } },
  "source": { "repository": "https://example.invalid/shop", "commitSha": "8f464ccac3c332167104310e84ac399df933edea" },
  "scenario": {
    "platform": "ios",
    "device": "iPhone 18 Pro",
    "steps": [{ "action": "press", "args": ["role=\"button\" label=\"Pay\" || label=\"Pay\""] }],
    "expected": "It shows the total",
    "actual": "The app fails when you pay without a discount"
  },
  "tool": { "name": "agent-device", "version": "0.22.21" },
  "result": { "outcome": "reproduced", "confirmed": true }
}
```

Steps written by hand are `{ "text": "…" }`. Each one is whole: a scenario of more than 100 steps is refused instead of cut. Those that only collect evidence, such as `screenshot`, are left out.

## Before you share it

- **Read it.** It keeps up to 40 lines of the log around the error and 8,000 characters of the screen, cleaned with the same patterns as a [diagnostic](issue-diagnostics.md#before-you-share-it), and without the path of the checkout. Patterns do not recognize every name or secret, the extra keys of your app do not apply here, and an Android snapshot also has your notifications.
- **Screenshots stay with you.** Nobody can clean an image automatically, so the record only has its SHA-256, size and type.
- **The files that you pass are not cleaned.** Delete `metro.log`, `screen.txt`, `steps.ad` and the screenshot when you finish.
- **Pulso does not receive it** by itself. You can [link its result to the issue](issue-fixes.md), without the evidence. `deleteAfter` says when to delete your copy.
- **Agent Device has its own data.** It keeps sessions and logs in your home folder and may ask npm for new versions. See its [security page](https://agent-device.dev/docs/security-trust).

To check a fix, turn a confirmed reproduction into a [regression test](issue-regression.md). It needs this checkout.

Then delete the code with [`pulso checkout remove`](issue-checkout.md#delete-it). It asks for `--force` if Expo changed `package.json`.

## Limits

- Only Expo apps, and errors of JavaScript. A native crash can be recorded, but not confirmed.
- A development build does not behave exactly like the one of the store. An error that only happens in Release has no error screen, so its line cannot be compared.
- Steps from Agent Device are read as [its help](https://agent-device.dev/docs/replay-e2e) describes them. If a later version writes them in another way, the command refuses the file instead of guessing.
