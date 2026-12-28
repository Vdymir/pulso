# Release registry

English · [Español](release-registry.es.md) · [Releases, deployments and environments](deployment-context.md) · [Expo OTA updates](ota.md)

Your app can say which [release and deployment](deployment-context.md) each event ran on. The registry says what those IDs mean: the commit, the files that were built, and what each deployment put on each platform and environment. CI registers them, and anyone who can read the app can look them up.

It is optional and only keeps records. It does not publish, promote or roll back anything, [OTA updates](ota.md) work the same with or without it, and it holds nothing about people.

| Object     | One for each                                  | Example                                                                |
| ---------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Release    | Version of your code, over all its platforms  | `checkout-2.4.0`, from commit `8f464cc…`                               |
| Artifact   | File that you built, known by its SHA-256     | The IPA of version 2.4.0, build 241                                    |
| Deployment | Time that you put a release in an environment | `9382716450-1`, to `production`                                        |
| Target     | Platform in that deployment                   | iOS, build 241, or an Expo update with its channel and runtime version |

## Create a token for CI

Under **Access**, create a token with **CI releases**, the `releases` scope, for this app. It registers and reads the releases of the apps you choose, and nothing else: it can't read reports, publish updates or delete what is registered. Store it as a CI secret, never in an app.

## Register what you built

Register the release after each build, with the files that came out of it:

```sh
API="https://pulso.example.invalid/api/apps/APP_ID"
AUTH="Authorization: Bearer $PULSO_API_TOKEN"
IPA_SHA256=$(shasum -a 256 build/Shop.ipa | cut -d ' ' -f 1)

curl -fsS "$API/releases" -H "$AUTH" -d @- <<JSON
{
  "releaseId": "checkout-2.4.0",
  "commitSha": "$GITHUB_SHA",
  "repository": "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY",
  "artifacts": [{ "artifactId": "$IPA_SHA256", "platform": "ios", "appVersion": "2.4.0", "buildNumber": "241" }]
}
JSON
```

- `releaseId` and `commitSha` are required. Use the `releaseId` that the app declares, and the full commit.
- `artifacts` is optional. Jobs that build other platforms send the same release with their own file, and Pulso adds it.
- Leave out what a file does not have. An Expo export for iOS and Android has no `platform`. Its ID is [not the one of a file](#expo-exports).
- On a pull request, use the head commit (`github.event.pull_request.head.sha`), because `GITHUB_SHA` is a temporary merge.

### Expo exports

An export is a folder, so the CLI gives it an ID from the files that it ships. Use it as the `artifactId`:

```sh
npx expo export --platform ios --platform android --source-maps
EXPORT_ID=$(npx @vdymirlabs/pulso-cli ota artifact)
```

[`pulso ota validate`](ota-validate.md) compares the export that you are about to publish with the registered one, and looks for a native build with its runtime version. For that, register your native builds with their `runtimeVersion`.

## Register where you deployed it

Do it right after the deployment succeeds, because the time that Pulso keeps is the time of the first request:

```sh
curl -fsS "$API/deployments" -H "$AUTH" -d @- <<JSON
{
  "deploymentId": "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "targets": [{ "platform": "ios", "artifactId": "$IPA_SHA256" }]
}
JSON
```

A target with an `artifactId` takes the version, build and runtime version from the file. Without one, write what you know, for example `{ "platform": "web", "appVersion": "2.4.0" }`. `platform` is the name that the SDK sends, such as `ios`, `android` or `web`.

### Expo updates

An update has its own ID for each platform. After `ota publish`, ask Pulso for them. This example uses a token with both the `ota` and `releases` scopes, and an update published with `--message "$GITHUB_SHA"`, as in [Publish from CI](ota.md#publish-from-ci). [`pulso ota promote`](ota-promote.md) can register its own deployment:

```sh
TARGETS=$(curl -fsS "$API/ota/updates?channel=production&limit=20" -H "$AUTH" | jq -c --arg commit "$GITHUB_SHA" '
  [.updates[] | select(.message == $commit) | { platform, runtimeVersion, channel, updateId: .id }] | unique_by(.platform)')

curl -fsS "$API/deployments" -H "$AUTH" -d @- <<JSON
{
  "deploymentId": "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "targets": $TARGETS
}
JSON
```

Pulso checks the platform, channel and runtime version of the updates that it published itself. If you publish with another service, send its update ID, and Pulso keeps what you declare.

## Retries and conflicts

Sending the same request again is safe: Pulso answers 200 and changes nothing. New things get 201.

What is registered is final. If a request says something else about the same ID, such as another commit for `checkout-2.4.0`, Pulso stores nothing of it and answers 409 with the fields that differ:

```json
{
  "error": "Release checkout-2.4.0 is already registered with different values: commitSha",
  "conflicts": ["commitSha"]
}
```

`curl -f` makes the job fail on it. Use a new ID instead of repeating the request. For previews of every commit, put the commit in the `releaseId`. A field that you left out the first time also counts as different later.

If you registered something wrong, an admin or a token with the `manage` scope can delete it and register it again, deployments before their release:

```sh
curl -fsS -X DELETE "$API/deployments/9382716450-1" -H "$AUTH"
curl -fsS -X DELETE "$API/releases/checkout-2.4.0" -H "$AUTH"
```

## Look it up

Reading needs the `read` or the `releases` scope.

```sh
# The commit behind the deploymentId of an error
curl -fsS "$API/deployments/9382716450-1" -H "$AUTH" | jq -r .commitSha

# What an Expo update was
curl -fsS "$API/deployments?updateId=6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10" -H "$AUTH"

# Where a store build went
curl -fsS "$API/deployments?platform=ios&appVersion=2.4.0&buildNumber=241" -H "$AUTH"

# The last deployment to production
curl -fsS "$API/deployments?environment=production&limit=1" -H "$AUTH"

# The releases of a commit
curl -fsS "$API/releases?commitSha=8f464ccac3c332167104310e84ac399df933edea" -H "$AUTH"
```

A deployment looks like this:

```json
{
  "deploymentId": "9382716450-1",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "repository": "https://example.invalid/shop/checkout",
  "createdAt": 1798488000000,
  "targets": [
    {
      "platform": "ios",
      "artifactId": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
      "appVersion": "2.4.0",
      "buildNumber": "241",
      "runtimeVersion": null,
      "channel": null,
      "updateId": null,
      "createdAt": 1798488000000
    }
  ]
}
```

`null` means unknown or not applicable. Lists come newest first, up to `limit` (50 by default, 200 at most), and `next` is the `before` of the following page. Encode IDs with slashes or spaces. The [protocol](../protocol/release-registry.md) has every field, filter and status.

## Limits

- The registry only knows what CI tells it. Pulso does not check that the commit exists, that a file has that hash or that the deployment worked.
- IDs that appear in events are never registered by themselves, and nothing is filled in for earlier releases. You can register those too.
- A store build may be in several environments. Without a `deploymentId` in the event, the list returns all of them and does not choose.
- "The last deployment" is the last one registered, not proof that everyone runs it.
- It is an API for now: the dashboard only shows its entries in the [audit log](audit-log.md).
