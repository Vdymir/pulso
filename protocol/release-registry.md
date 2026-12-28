# Release registry

An event says which release and deployment it ran on ([deployment-context.md](deployment-context.md)). The registry says what those IDs are: the commit, the files that were built and what each deployment put on each platform. CI writes it, once per build and once per deployment. Apps and SDKs never call it, and it holds nothing about people. See the [guide](../docs/release-registry.md).

## Objects

| Object     | ID                                                                              | Holds                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Release    | `releaseId`, as in `ctx`                                                        | `commitSha`, `repository` and its artifacts                                                                                |
| Artifact   | `artifactId`, the SHA-256 of a built file or of an [Expo export](#expo-exports) | `platform`, `appVersion`, `buildNumber` and `runtimeVersion` of that file                                                  |
| Deployment | `deploymentId`, as in `ctx`                                                     | `releaseId`, `environment` and one target per platform                                                                     |
| Target     | `platform`, within its deployment                                               | `artifactId`, `appVersion`, `buildNumber`, `runtimeVersion`, `channel` and `updateId`, each one only when it applies to it |

- `releaseId`, `deploymentId`, `environment`, `platform`, `appVersion`, `buildNumber` and `channel` follow the rules of `ctx`: trimmed, up to 80 characters, compared with case, without square brackets or control characters. `platform` is the one that the SDK sends, such as `ios`.
- `commitSha` is the full commit in lowercase hex, 40 or 64 characters. `artifactId` is 64 lowercase hex characters.
- `repository` is an `https` URL without user, query or fragment, so it cannot carry a credential.
- `runtimeVersion` has up to 128 printable ASCII characters and `updateId` is a lowercase UUID, as in the [update manifest](ota.md#manifest).
- IDs belong to one app. The same ID in another app is another object.

## Expo exports

`expo export` writes a folder, not a file. Its `artifactId` is the SHA-256 of a list with `metadata.json` and every file that it names, the bundle and the assets of each platform. The list has one line per file, without repeated paths and sorted by the bytes of the path: the SHA-256 of the file in lowercase hex, two spaces, the path as `metadata.json` writes it and a line feed. That is the output of `shasum`:

```sh
cd dist
{ echo metadata.json; jq -r '.fileMetadata[] | .bundle, .assets[].path' metadata.json; } |
  LC_ALL=C sort -u | xargs shasum -a 256 | shasum -a 256
```

Those are the files that a published update takes from the export, so the ID is the same wherever it is copied and whatever channel it goes to. Source maps are not in it. Neither are the runtime version and the app config, which the manifest takes from the project.

## Rules

- **Final.** What is registered never changes. A request that contradicts it gets 409 with the fields in `conflicts`, and nothing of that request is stored.
- **Repeatable.** The same request again gets 200, the stored object and no new audit entry. `createdAt` is always the time of the first one.
- **Additive.** A request may add artifacts to a release or platforms to a deployment, so parallel jobs can each register their part. It gets 201 when it stored something.
- **Missing is unknown.** A field left out is stored as `null`. Adding it later is a contradiction, like any other difference.
- **One file, one identity.** An artifact is the same in every release of the app that ships it, and its fields must match in all of them. Its commit is the one of each release.
- **Never guess.** A deployment names a release that is registered, and an artifact of that release. A target takes `appVersion`, `buildNumber` and `runtimeVersion` from its artifact when the request leaves them out, because they describe the same file. Nothing else is filled in: not from events, not from a channel and not from a published update.
- **Updates are checked.** When Pulso itself published the `updateId` for the app, the `platform`, `runtimeVersion` and `channel` that the target declares must be the ones in its manifest. An update that Pulso does not know is stored as declared.
- **No effect on apps.** Registering does not publish, promote or roll back anything, and OTA delivery and ingest never look at the registry.

## Routes

Admin routes with a bearer token. Registering needs the `releases` permission, reading needs `read` or `releases`, and deleting needs `manage`. `releases` gives no other access, a token can only carry it for a list of apps, and `manage` includes it. Members register only with the `admin` role.

| Route                                               | Purpose                                                                                                                                                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/apps/:appId/releases`                    | Registers a release, or adds artifacts to it ([schema](schemas/release.json))                                                                                                                               |
| `GET /api/apps/:appId/releases`                     | `{ releases, next }`, newest first. Filters: `commitSha` and `artifactId`                                                                                                                                   |
| `GET /api/apps/:appId/releases/:releaseId`          | One release with its artifacts                                                                                                                                                                              |
| `DELETE /api/apps/:appId/releases/:releaseId`       | Deletes a release without deployments, and the artifacts that no other release has                                                                                                                          |
| `POST /api/apps/:appId/deployments`                 | Registers a deployment, or adds platforms to it ([schema](schemas/deployment.json))                                                                                                                         |
| `GET /api/apps/:appId/deployments`                  | `{ deployments, next }`, newest first. Filters: `releaseId`, `environment`, `platform`, `artifactId`, `appVersion`, `buildNumber`, `runtimeVersion`, `channel` and `updateId`, the last seven on one target |
| `GET /api/apps/:appId/deployments/:deploymentId`    | One deployment with its targets and the `commitSha` and `repository` of its release                                                                                                                         |
| `DELETE /api/apps/:appId/deployments/:deploymentId` | Deletes a deployment                                                                                                                                                                                        |

Lists take `limit` (1 to 200, 50 by default) and `before`, the `next` of the previous page. Encode IDs in paths and queries (`encodeURIComponent`).

| Status | Meaning                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 200    | Read, or already registered with the same values                                                                                |
| 201    | Something new was registered                                                                                                    |
| 204    | Deleted                                                                                                                         |
| 400    | Invalid body or filter. Unknown fields and filters, and empty filters, are errors, so a typo or an unset variable is not missed |
| 401    | No valid credential                                                                                                             |
| 403    | The credential lacks the permission                                                                                             |
| 404    | Unknown app, release or deployment, or an app outside the token's list                                                          |
| 409    | It contradicts what is registered, needs a release or artifact that is not registered, or the release still has deployments     |
| 413    | The body is over 100,000 bytes                                                                                                  |

Retry network errors, 429 and 5xx with the same body. Never retry a 409: the same request will get the same answer.

A list can return several deployments for one build, because the same file may go to several environments. The registry does not choose one: only the `deploymentId` or the `updateId` of the event can say more.
