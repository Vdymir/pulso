# Promote an Expo OTA update

English · [Español](ota-promote.es.md) · [Expo OTA updates](ota.md) · [Validate an update](ota-validate.md)

`pulso ota promote` publishes in `production` the same export that you tested in `preview`. It does not export or build anything: it compares every file with what `preview` receives and with the [validation report](ota-validate.md#json-report), and signs the update again for the new channel. The key stays on your machine or in CI, and never reaches Pulso.

## Promote

You need the exact `dist` folder that you published in `preview`, not a new export of the same commit, and a token with the `ota` and `releases` scopes. Register the export and your native builds in the [release registry](release-registry.md#expo-exports) first.

```sh
export PULSO_API_TOKEN=pat_…

# 1. Test it: publish the export in preview
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel preview --private-key ../keys/private-key.pem

# 2. Validate it for production, with the results of the tests
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem \
  --release checkout-2.4.0 --evidence evidence --json > ota-report.json

# 3. Promote it
npx @vdymirlabs/pulso-cli ota promote --endpoint https://pulso.example.invalid --app APP_ID \
  --from preview --channel production --report ota-report.json --private-key ../keys/private-key.pem \
  --deployment 9382716450 --environment production
```

```text
Export 1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9
Commit 8f464ccac3c332167104310e84ac399df933edea · checkout-2.4.0
Verified ios 1.0.0 → preview: 92cf7f32-3ffc-4ae7-b3b6-25e55e2f7c30
Files uploaded: 0 of 31
Published ios 1.0.0 → production: 6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10
Registered deployment 9382716450
```

`--dry-run` checks everything and changes nothing. `--platform`, `--dir`, `--project`, `--certificate` and `--key-id` work as in `ota publish`, and `--message` replaces the one in the update list. `--rollout 5` offers it to 5% of production first: see [gradual rollouts](ota-rollouts.md). If you validated only one platform, promote it with the same `--platform`.

## What it checks

Everything is checked before the first change. If something does not match, it says what, exits with `1` and publishes nothing.

| What          | Must be true                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Report        | It passed, covers these platforms, is of this app, export and destination channel, and is less than 24 hours old                                                                                                               |
| Files         | The ID of the export, with the SHA-256 of its bundles and assets, is the one in the report                                                                                                                                     |
| Source        | What `--from` receives now, for that platform, runtime version and key, has a valid signature and exactly the same bundle and assets                                                                                           |
| Provenance    | The report confirmed the commit and the release, and the registry still has that release with this commit and export                                                                                                           |
| Destination   | Updates are on, `updates.url` is this app's, the certificate is registered and in date, and the registry has a native build with that runtime version for the channel. The build may be missing only if the report accepted it |
| Signature     | Your private key belongs to the app's certificate, which verifies the new manifest                                                                                                                                             |
| Later updates | The destination did not already receive this export and replace it afterwards                                                                                                                                                  |

The report may accept other missing evidence with `--allow-missing`, such as `rollback` the first time. It cannot accept a missing `commit` or `release`.

The new update keeps the runtime version, the files and the app config of the source. Only its ID, date, channel and signature change. **The app config is the one that you published in `preview`**, so an API address for tests in `extra` or in the bundle would reach production too. If the config of the project is now different, `promote` warns with the names of the fields. Use the same config in both channels, and only change `expo-channel-name`.

## Register the deployment

`--deployment` and `--environment` go together and are optional. After publishing, they register the deployment with the release, the export and the ID of each update, so you can tell later where each update came from. Pulso does not guess the environment from the channel.

## If it fails

Run the same command again, with the same `--deployment`:

- What the destination already receives, or is rolling out, is not published again, also when the connection was cut and you don't know whether it arrived. The percentage stays as it is.
- If only the deployment was not registered, the command registers it.
- Both platforms are published together, or none is.
- If the server lost a file, it is uploaded from your export.
- If the report expired, validate again. You do not need to export or repeat the tests.

If the destination has moved on to another update since then, repeating an old job does not undo it. The error gives the `ota rollback` command for when you do want to return.

## In CI

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-promote.yml) has a GitHub Actions workflow that continues the one of [`ota validate`](ota-validate.md#in-ci). It takes the export of that run, publishes it in `preview`, waits for the approval of the `production` environment, validates it again and promotes it. It fails at the start if that environment has no required reviewers, because GitHub would not wait.

Use the run ID as `--deployment`, without the attempt, so a repeated job keeps the same one. Let only one promotion run at a time, with `concurrency`: the server does not lock the channel between the check and the publication.

## Limits

- The report is not signed. `promote` checks the files, the source, the certificate and the registry again, but takes the test results from it. Only use reports from your own CI.
- Only what the source channel receives now can be promoted. If `preview` already has a newer export, promote that one or publish this one there again. An open rollout in `preview` must finish first.
- It does not prove that anybody tried the update in `preview`, or that it works in a production build. The runtime version only guarantees the same native code with the `fingerprint` policy.
