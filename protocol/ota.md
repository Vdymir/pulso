# Expo OTA updates

Pulso serves over-the-air updates to Expo apps with the [Expo Updates v1](https://docs.expo.dev/technical-specs/expo-updates-1/) protocol. The client is the stock `expo-updates` library. Pulso SDKs take no part in it: updates need no public key, no consent and no SDK, and the server stores nothing about the devices that ask. The feature is off until an admin turns it on for an app. See the [guide](../docs/ota.md).

## Update request

`GET /v1/updates/:appId` is the app's `updates.url`. It holds the app ID, which never changes, because installed builds keep the URL forever and public keys can be rotated.

| Header                  | Required | Value                                                                       |
| ----------------------- | -------- | --------------------------------------------------------------------------- |
| `expo-protocol-version` | Yes      | `1`                                                                         |
| `expo-platform`         | Yes      | `ios` or `android`                                                          |
| `expo-runtime-version`  | Yes      | The build's runtime version, up to 128 printable ASCII characters           |
| `expo-channel-name`     | Yes      | The build's channel, `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. There is no default |
| `accept`                | No       | Without it, the server answers `multipart/mixed`                            |
| `expo-expect-signature` | No       | `sig, keyid="…", alg="rsa-v1_5-sha256"`                                     |

The answer is the update with the newest `createdAt` that was published for exactly that app, channel, platform and runtime version. With a `keyid`, only updates signed with that key count, because the build would reject the others. The server always returns that update, also to a build that already runs it; the client compares the IDs.

| Status | Meaning                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------- |
| 200    | The manifest, as a `multipart/mixed` part named `manifest`, `application/expo+json` or `application/json`         |
| 204    | No update. It carries the common headers, and a client that verifies signatures accepts it unsigned               |
| 400    | A required header is missing or invalid                                                                           |
| 404    | Unknown app, or updates are off for it                                                                            |
| 406    | Another protocol version, format or signature algorithm, or no update for a client that does not accept multipart |

200 and 204 answers have `expo-protocol-version: 1`, `expo-sfv-version: 0`, `expo-manifest-filters: channel="<channel>"` and `cache-control: private, max-age=0`. When the client sent `expo-expect-signature`, the manifest comes with `expo-signature: sig="…", keyid="…", alg="rsa-v1_5-sha256"`, as a part header in multipart and as a response header otherwise. The server sends no directives, extensions or binary patches.

## Manifest

The publisher builds and signs the manifest ([schema](schemas/otaManifest.json)). The server stores the signed text and serves it without changing a byte. On top of the Expo specification:

- `metadata.channel` and `metadata.platform` name the audience, so the signature covers them. Other metadata values are strings.
- `createdAt` is UTC with milliseconds, newer than the last update of the same audience and at most five minutes ahead of the server.
- Asset `url`s are `<updates.url>/assets/<hash>.<extension>`, with `hash` the base64url SHA-256 of the file. `contentType` follows from the extension, with the table that `GET /api/apps/:appId/ota` returns as `assetTypes`. Any other kind of file, such as HTML or SVG, uses `bin` (`application/octet-stream`) and keeps its real extension in `fileExtension`.
- `key` matches `[A-Za-z0-9_-]{1,128}` and is unique. `fileExtension` is required in `assets`, because iOS stops the app without it.

## Assets

`GET /v1/updates/:appId/assets/<hash>.<extension>` returns a file for as long as the app exists. Only files of a published update are available. Answers are immutable for caches, compressed with Brotli or gzip when the client accepts it, and never render in a browser (`nosniff`, `attachment` and a sandboxed content security policy).

## Publishing

These admin routes take a bearer token. `PUT /api/apps/:appId/ota` needs the `manage` permission. Uploading and publishing need `ota`, and reading needs `read` or `ota`.

`ota` is the least a publisher needs. It gives no other access, and a token can only carry it for a list of apps, never for all of them. `manage` includes it. Members publish only with the `admin` role.

| Route                                      | Purpose                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `GET /api/apps/:appId/ota`                 | Whether updates are on, the URLs, the asset types and the certificates                                       |
| `PUT /api/apps/:appId/ota`                 | `{ enabled, certificate?: { keyId, pem } }`. Turning updates on needs a certificate                          |
| `POST /api/apps/:appId/ota/assets/missing` | `{ hashes }` returns the ones to upload                                                                      |
| `PUT /api/apps/:appId/ota/assets/:hash`    | The file as the body, up to 100 MB. The server checks its SHA-256                                            |
| `POST /api/apps/:appId/ota/updates`        | Publishes one update per platform ([schema](schemas/otaPublish.json)). All become available at once, or none |
| `GET /api/apps/:appId/ota/updates`         | Lists updates, newest first. Filters: `channel`, `platform`, `runtimeVersion`, `limit` and `before`          |
| `GET /api/apps/:appId/ota/active`          | What builds receive now: the newest update of each channel, platform, runtime version and key                |
| `GET /api/apps/:appId/ota/adoption`        | People seen running each update in the last `days`. Only `read`                                              |
| `GET /api/apps/:appId/ota/updates/:id`     | One update with its manifest and signature                                                                   |

Adoption never comes from update requests, which are not counted. It groups the `perf` events that SDKs send with consent by user and platform, and takes `ctx.updateId` from the latest one. `users` of a platform is everyone measured on it, also on the embedded bundle.

The server refuses an update that is unsigned, that its registered certificate cannot verify or whose files it does not have. The private key stays with the publisher. A rollback is a new update with the content of an earlier one, its own `id` and `createdAt`, a new signature and `rollbackOf`.

A promotion is a new update with the content of the one that another channel receives: the same `runtimeVersion`, `launchAsset`, `assets` and `extra`, with its own `id` and `createdAt`, the new `metadata.channel` and a new signature. It has no `rollbackOf`, which only names updates of the same audience. The publisher compares and signs it, and the server treats it like any other update. Its origin can be [registered](release-registry.md) as a deployment, with the `artifactId` of the export and the `updateId`.
