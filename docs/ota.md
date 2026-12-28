# Expo OTA updates

English · [Español](ota.es.md)

Pulso is an open source alternative to EAS Update for delivering JavaScript and assets from your own server. You manage hosting, bandwidth and signing keys.

Apps use the stock [`expo-updates`](https://docs.expo.dev/versions/latest/sdk/updates/) library, and Pulso implements the server side of its [protocol](../protocol/ota.md). Your machine or CI signs every update, and apps reject what your key did not sign, even if someone takes over the server.

Updates are independent of the rest of Pulso. They work without the Pulso SDK, ignore analytics consent because they collect nothing, and are off until you enable them for an app.

**An update cannot change native code.** A new native library, permission, icon or Expo SDK version needs a new build. The runtime version is what keeps an update away from builds that cannot run it, so read [Runtime versions](#runtime-versions) before your first release.

## Set up an app

You need a Pulso server that phones can reach over HTTPS, with `PUBLIC_URL` set to its final address, and an Expo project. Run these steps in the project.

### 1. Create the signing key

```sh
npx expo install expo-updates
npx expo-updates codesigning:generate \
  --key-output-directory ../keys \
  --certificate-output-directory certs \
  --certificate-validity-duration-years 10 \
  --certificate-common-name "Your company"
npx expo-updates codesigning:configure \
  --certificate-input-directory certs --key-input-directory ../keys
```

Commit `certs/certificate.pem`, which is public and goes inside the app. **Never commit `../keys/private-key.pem`.** Keep it in a password manager or your CI's secret store, with a backup: without it you cannot update the builds you already shipped. Use a different key for each app.

### 2. Configure the app

Pulso uses the app ID from **Settings** in the dashboard. Add the update URL, the channel and a runtime version to the app config. [examples/expo-ota](../examples/expo-ota/app.json) has a complete one.

```json
{
  "expo": {
    "runtimeVersion": "1.0.0",
    "updates": {
      "url": "https://pulso.example.invalid/v1/updates/APP_ID",
      "requestHeaders": { "expo-channel-name": "production" },
      "codeSigningCertificate": "./certs/certificate.pem",
      "codeSigningMetadata": { "keyid": "main", "alg": "rsa-v1_5-sha256" }
    }
  }
}
```

### 3. Turn updates on

Turning updates on and registering the certificate decide whose updates your apps accept, so they need an API token with the `manage` scope. Create one under **Access**, limited to this app. It can also change and delete the app: give it a short expiry and revoke it when you finish. To publish, use a token that [can only publish](#publish-from-ci).

```sh
export PULSO_API_TOKEN=pat_…
npx @vdymirlabs/pulso-cli ota enable --endpoint https://pulso.example.invalid --app APP_ID
```

It sends only the public certificate of the app config and prints the `updates.url` that the app must have.

### 4. Make the first native build

The URL, the channel, the certificate and the runtime version are part of the native app. Make a new build with `npx expo run:ios --configuration Release`, `npx expo run:android --variant release`, EAS Build or your usual process, and distribute it. If you keep the `ios` and `android` folders in your repository, run `npx expo prebuild` first or set the same values in them.

Builds made before this step never receive updates. Neither do Expo Go and development builds connected to Metro.

## Publish an update

Export and publish right away, from the same commit, so the app config and the bundle match:

```sh
npx expo export --platform ios --platform android
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem --message "Fix the checkout button"
```

The CLI reads the export in `dist`, takes the runtime version and the public config from the project, uploads the files that the server does not have, signs one manifest per platform and publishes them together. Either both platforms change or none does. Add `--dry-run` to see what it would do, or `--platform ios` to publish only one. `--project` points to a project in another folder, and `--runtime-version` replaces the resolved one.

By default, an app looks for updates when it starts, downloads them in the background and runs them the next time it starts. To check yourself, close the app, open it twice and look at `Updates.updateId`. `Updates.checkForUpdateAsync()`, `Updates.fetchUpdateAsync()` and `Updates.reloadAsync()` do it on demand.

If you use Pulso for errors, export with `--source-maps` and upload each map with the ID that `ota publish` printed for its platform as the release: see [source maps](integrations.md).

To check an export first, without publishing it, run [`pulso ota validate`](ota-validate.md). It looks at the signature, the files, the runtime version, the commit, what you could roll back to and your test results.

To offer an update to 5% of installations first, and decide each step, add `--rollout 5`: see [gradual rollouts](ota-rollouts.md).

## Undo an update

```sh
npx @vdymirlabs/pulso-cli ota list --endpoint https://pulso.example.invalid --app APP_ID --platform ios
npx @vdymirlabs/pulso-cli ota rollback --endpoint https://pulso.example.invalid --app APP_ID \
  --to UPDATE_ID --private-key ../keys/private-key.pem
```

`list` marks with `*` what everyone in each channel, platform and runtime version receives now. Apps only move to newer updates, so a rollback publishes the content of an earlier one again, with a new ID, time and signature, for the same channel, platform and runtime version. Run it once per platform.

The bundle inside the native build is not in that list. To go back to it, check out the commit of that build, export it and publish it. Do this once after each release if you want `rollback` to always have a safe target.

## See updates in the dashboard

**Setup → OTA updates** shows, for one app:

- **What apps receive now**: the newest update for everyone in each channel, platform and runtime version. After a key rotation, builds with the old key have their own row.
- **Gradual rollouts**: updates that only [part of the installations](ota-rollouts.md) are offered, with the controls to go on, pause or cancel.
- **Automatic pauses**: off by default. Lets Pulso [pause](ota-policies.md) the rollouts of a channel when an update is proven to do worse, and shows what it decided.
- **History**: everything published, with its message and rollbacks. The filters by platform, channel and runtime apply to both lists.
- **Go back to this**: prepares the `ota rollback` command of an earlier update. You run it where your key is. The dashboard never asks for a private key, and Pulso has no way to sign or publish an update by itself.
- **Seen running it**: the share of people who run each update, when Pulso can measure it.

**Pulso does not count installs or downloads.** Requests for updates carry no person, and most come from builds that already have the update. The figure comes from the [performance data](performance.md) that the Pulso SDK sends with consent, whose `updateId` says which update was running. It covers the people measured on that platform during the period, each one under the update they ran last. People without consent are missing, so read it as a sample: it tells you whether an update is reaching people, not how many have it. Without that data the dashboard says **Not measured** instead of zero.

## Channels

A build only receives updates of its channel, and every build must name one. Use, for example, `preview` for testers and `production` for the stores, setting `expo-channel-name` from an environment variable in `app.config.js`. To take a tested export from one to the other without exporting again, use [`pulso ota promote`](ota-promote.md).

## Runtime versions

A build only receives updates with exactly its runtime version. Choose a policy that changes whenever native code does:

If you keep native folders, use an explicit value such as `"1.0.0"` in the app config and native projects. Change it with every native change. Expo can reject automatic policies in bare projects.

- `{ "policy": "appVersion" }` uses `version`. Raise it with every native change.
- `{ "policy": "fingerprint" }` computes it from the native dependencies and config, so you cannot forget.

A wrong runtime version can crash the app on launch. Pulso cannot detect it, because the server only sees the JavaScript. Try each update on a real build in a test channel first.

## Publish from CI

Create a token under **Access** with **CI OTA updates**, the `ota` scope, for this app. It can publish, list and roll back the updates of the apps you choose, and change their rollouts, and nothing else: it can't read reports, turn updates on or off, change the certificate or reach another app. Pulso refuses to create one for all apps. Someone who steals it can't publish without your key, but could fill the disk with files or move an open rollout, so revoke it if it leaks.

Store the private key and the API token as separate secrets. Write the key to a temporary file and delete it at the end:

```yaml
- run: npx expo export --platform ios --platform android
- run: |
    trap 'rm -f "$RUNNER_TEMP/ota.pem"' EXIT
    (umask 077 && printf '%s\n' "$OTA_PRIVATE_KEY" > "$RUNNER_TEMP/ota.pem")
    npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
      --channel production --private-key "$RUNNER_TEMP/ota.pem" --message "$GITHUB_SHA"
  env:
    OTA_PRIVATE_KEY: ${{ secrets.OTA_PRIVATE_KEY }}
    PULSO_API_TOKEN: ${{ secrets.PULSO_API_TOKEN }}
```

To test and [validate the export](ota-validate.md#in-ci) before this step, start from the workflow in [examples/expo-ota](../examples/expo-ota/.github/workflows/ota-validate.yml).

## Run it in production

- **Storage.** The database holds the signed manifests, and the files live in `PULSO_OTA_DIR`: by default the `ota` folder next to the database, `/data/ota` in Docker, inside the same volume. Each file is stored once per app, under its SHA-256, and never changes. Pulso deletes them only with their app, because an installed app may ask for any of them at any time, so watch the disk space. `GET /api/apps/APP_ID/ota` returns the total in `stored`.
- **Backups.** Pulso's [scheduled backups](https://pulso.vdymirlabs.com/docs/deploy/#backups) include the files, in a `pulso-ota-files` folder that all of them share next to the databases, and a restore brings them back. Take that folder along when you copy backups elsewhere. Backups never include your private key, because Pulso doesn't have it: keep your own copy. If the server loses a file, **Security** shows the last backup as incomplete. Publish that export again to upload what is missing.
- **Address.** Installed builds keep `updates.url` forever and signed manifests hold absolute URLs. Keep the domain. If you must move, keep the old address working until no build uses it, change `PUBLIC_URL`, and publish again.
- **Reverse proxy.** Allow request bodies of 100 MB, the largest file. A CDN can cache `/v1/updates/*/assets/*`, but must respect the `private, max-age=0` of the update itself.
- **Turn it off.** `pulso ota disable` stops all delivery at once. Apps keep running the update they have. `enable` brings everything back.

## Rotate the key

Before the certificate expires, or if the key leaks, create a new key in another folder, set a new `keyid` such as `main-2` in `codeSigningMetadata`, run `ota enable` again and make a new native build. Each build only gets updates signed with its own key. To update the old builds too, publish from a checkout that still has their certificate, with the old key.

A leaked key alone cannot publish: that also takes a token with the `ota` or `manage` scope. Revoke the tokens under **Access**, and stop using the key as soon as the new build is out.

## Privacy and limits

Pulso stores nothing about the devices that ask for updates: no address, no ID and no count. A [gradual rollout](ota-rollouts.md#how-the-group-is-chosen) uses the random ID that `expo-updates` sends only while it answers. The audit log records who published what. Anyone who knows the app ID can download its updates, as they could unpack the app, so never put secrets in the bundle or the public config.

- Files up to 100 MB, manifests up to 1 MB and 5,000 files per update.
- Only signed updates with RSA keys of 2,048 bits or more, the kind that `expo-updates` creates.
- No binary patches or rollback to the embedded bundle by directive yet.

## When an app does not update

| Symptom                                | Check                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| HTTP 404 from `updates.url`            | The app ID, and that `ota enable` ran                                                               |
| HTTP 400                               | The build has no `expo-channel-name`                                                                |
| HTTP 204, no update                    | `ota list` shows an update with the same channel, platform, runtime version and key ID as the build |
| Only some installations get it         | `ota list` shows it as gradual. See [rollouts](ota-rollouts.md)                                     |
| The download works but nothing changes | The update must be newer than the native build. Open the app twice                                  |
| Signature errors in the app's log      | The build embeds another certificate or `keyid`. `Updates.readLogEntriesAsync()` returns the log    |

```sh
curl -i https://pulso.example.invalid/v1/updates/APP_ID \
  -H 'expo-protocol-version: 1' -H 'expo-platform: ios' \
  -H 'expo-runtime-version: 1.0.0' -H 'expo-channel-name: production'
```
