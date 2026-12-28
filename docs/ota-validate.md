# Validate an Expo OTA update

English · [Español](ota-validate.es.md) · [Expo OTA updates](ota.md) · [Release registry](release-registry.md)

`pulso ota validate` checks an Expo export before you publish it: that builds can run it, that they will accept its signature, that no file is damaged, which commit it is, whether you could go back, and which tests passed on it. It reads the project, the export and your server. **It never publishes, uploads or changes anything**, and `ota publish` works the same with or without it.

## Run it

Export with source maps and validate from the same checkout:

```sh
export PULSO_API_TOKEN=pat_…
npx expo export --platform ios --platform android --source-maps
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem
```

The token needs the `ota` scope, and `releases` to read the [release registry](release-registry.md). Without `--private-key` everything but the signature is checked, so you can keep the key out of that job.

```text
APP_ID → production
Export 1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9
Commit 8f464ccac3c332167104310e84ac399df933edea

PASS     target              https://pulso.example.invalid/v1/updates/APP_ID
PASS     bundle ios          _expo/static/js/ios/index-b368502ec01153b3f8f9715a4fc364f4.hbc, 1.2 MB
MISSING  rollback ios        No earlier update with other content for this channel, runtime and key. …
FAIL     e2e                 The results are of another export, 33089a4c…

Do not publish. 1 failed, 1 without evidence
Nothing was published or changed.
```

| Status    | Meaning                                                                       |
| --------- | ----------------------------------------------------------------------------- |
| `PASS`    | Checked, and it is right                                                      |
| `WARN`    | It can be published, but look at it first                                     |
| `FAIL`    | It is wrong, or it contradicts what you said about it                         |
| `MISSING` | There is nothing to check it with. It is not a failure, and not a pass either |

| Exit code | Meaning                                                                                |
| --------- | -------------------------------------------------------------------------------------- |
| 0         | Nothing failed and no evidence is missing, apart from what you allowed                 |
| 1         | It could not validate: wrong flags, no export, no connection or a token without access |
| 2         | At least one check failed                                                              |
| 3         | Nothing failed, but evidence is missing                                                |

Accept missing evidence by name, for example `--allow-missing rollback,integration`. The report still shows it, marked as allowed. It never hides a failure.

## What it checks

| Check                        | Passes when                                                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `target`                     | Updates are on and `updates.url` is this app's. It warns if the config has another channel                                                                                                                                       |
| `certificate`                | The app's certificate is the one that the server has for its key ID, and is in date. It warns 30 days before it expires                                                                                                          |
| `commit`                     | The checkout is at `--commit`, or at any commit without the flag, and tracked files have no changes                                                                                                                              |
| `release`                    | The release of `--release` is registered with this commit and this export                                                                                                                                                        |
| `bundle`                     | Each platform has its bundle, and a Hermes one is complete: its length and the SHA-1 inside it match                                                                                                                             |
| `assets`                     | Every asset is in the export, is not empty, still has the MD5 that Metro named it after, and is within the server's limits                                                                                                       |
| `source-map`                 | Each bundle has a flat v3 map with mappings next to it. It warns if the map is too large for `upload-map`                                                                                                                        |
| `runtime`                    | The project gives a valid runtime version. It warns if `--runtime-version` is another one                                                                                                                                        |
| `build`                      | A deployment in the registry has a native build with that platform and runtime version, on this channel or without one                                                                                                           |
| `signature`                  | The certificate verifies the manifests of this export signed with your key. The signed manifests are discarded and never shown                                                                                                   |
| `rollback`                   | An earlier update with other content, for the same channel, platform, runtime version and key, has a valid signature and all its files on the server. That is what [`ota rollback`](ota.md#undo-an-update) needs to return to it |
| `unit`, `integration`, `e2e` | [Results](#test-results) of those tests passed on this export                                                                                                                                                                    |

It reads the export, builds the manifests and signs them with the same code as `ota publish`. `--platform`, `--dir`, `--project`, `--runtime-version`, `--certificate` and `--key-id` do the same in both, so pass the same ones.

## The ID of an export

Test results and the registry refer to an export by its ID, a SHA-256 of the files that `ota publish` sends:

```sh
npx @vdymirlabs/pulso-cli ota artifact
```

It needs no server or token. Copying the export or removing its source maps keeps the ID, and any other change gives another one. It is the `artifactId` to [register](release-registry.md#expo-exports) for the export. The [protocol](../protocol/release-registry.md#expo-exports) says how to get it without the CLI.

To confirm that somebody can receive the update, also register each native build that you distribute, with its `runtimeVersion` and a deployment. See [Register what you built](release-registry.md#register-what-you-built).

## Test results

Each test job writes a small JSON file, and `--evidence` takes a folder with them or a single file:

```json
{
  "kind": "e2e",
  "artifactId": "1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "status": "passed",
  "platforms": ["ios"],
  "tests": 14,
  "url": "https://example.invalid/shop/actions/runs/9382716450"
}
```

- `kind` is `unit`, `integration` or `e2e`, and `status` is `passed` or `failed`. With `artifactId` and `commitSha`, they are required.
- `platforms` is required for `e2e`. Every platform that you validate needs a result. Without it, a result counts for both.
- `tests` is how many ran. A run with `0` proves nothing, so it counts as missing.
- `url` is an `https` link to the run, without user, query or fragment.

Results of another export or commit fail, because the tests ran on something else. If the folder also has results of this export, only those count.

Unit and integration tests usually run on the source code, so the file says that the export came out of the same commit. An E2E result only means something if the build under test ran this export, for example after publishing it to a test channel: the same export in another channel keeps its ID.

## JSON report

With `--json`, stdout has only the report, and the readable one goes to stderr:

```sh
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --evidence evidence --json > ota-report.json
```

```json
{
  "version": 1,
  "result": "incomplete",
  "checkedAt": "2026-12-28T15:39:04.120Z",
  "app": "APP_ID",
  "channel": "production",
  "artifactId": "1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "releaseId": null,
  "platforms": [
    {
      "platform": "ios",
      "runtimeVersion": "1.0.0",
      "bundleSha256": "13e0c0d3b4a10436f3895cc277eb671a5ca9d9af679e3f882b5b43856e4716a7",
      "rollbackTo": "92cf7f32-3ffc-4ae7-b3b6-25e55e2f7c30"
    }
  ],
  "checks": [
    { "check": "release", "status": "missing", "detail": "Pass --release to compare the export with the registry" },
    { "check": "rollback", "platform": "ios", "status": "pass", "detail": "92cf7f32-…, published on 2026-12-20" }
  ]
}
```

`result` is `pass`, `fail` or `incomplete`. `status` is `pass`, `warn`, `fail` or `missing`, with `allowed: true` when you accepted it. `null` is unknown. Read `check` and `status` from your scripts, not `detail`, whose text may change and follows `--lang`.

The report has no token, key, signature or manifest. Values of environment variables whose name looks like a secret are replaced with `***`, in case Expo prints one. It does have commits, addresses and file names of your project.

## In CI

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-validate.yml) has a GitHub Actions workflow. It exports once, registers the release, runs the tests on that export, validates it and keeps the report. It does not publish. To publish afterwards, download the same export instead of exporting again, and [promote it](ota-promote.md) with the report.

## Limits

- It describes the moment it runs. Another update, a new certificate or an expired token can change the result before you publish, and `ota publish` does not read the report. `ota promote` does, and checks the server again.
- An export does not say which commit it came from. `commit` looks at the checkout, and `release` and the test results repeat what CI declared. Anyone who can write those files or register releases can declare something false.
- The same runtime version does not prove that the native code is the same, except with the `fingerprint` policy. Test on a real build.
- Hermes bytecode does not name its source map. They are matched by file name, and `validate` does not upload the map.
- `ota rollback` cannot return to the bundle inside the native build, so `validate` does not count it as a rollback.
- It does not download updates as a device does. Open one in a test channel to see it running.
