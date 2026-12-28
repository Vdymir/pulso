# Releases, deployments and environments

English · [Español](deployment-context.es.md) · [Release registry](release-registry.md) · [Platform SDKs](platforms.md) · [Expo OTA updates](ota.md)

Tell Pulso which release and deployment each copy of your app belongs to, and every event, error and performance sample keeps it. It is optional: without it everything works as before.

| Field          | What it names                                                                                   | Example          |
| -------------- | ----------------------------------------------------------------------------------------------- | ---------------- |
| `releaseId`    | The logical release, one name for all its platforms, builds and deployments                     | `checkout-2.4.0` |
| `deploymentId` | One rollout to one environment. Deploying again is another deployment, even with the same files | `9382716450-1`   |
| `environment`  | Where it was deployed                                                                           | `production`     |

The version, the build and, in Expo, the runtime version, the update and the channel are sent apart, as always. The [protocol](../protocol/deployment-context.md) defines every field and maps them to CI and OpenTelemetry.

## Set it when you create the client

```ts
// JavaScript
createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  deployment: { releaseId: "checkout-2.4.0", deploymentId: "9382716450-1", environment: "production" },
});
```

```swift
// Swift
let client = try Pulso(
  publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!,
  deployment: PulsoDeployment(releaseId: "checkout-2.4.0", environment: "production"))
```

```kotlin
// Android
val client = Pulso("pk_demo", "https://example.invalid", filesDir,
    deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production"))
```

```dart
// Flutter
final client = await Pulso.create(
    publicKey: 'pk_demo', endpoint: 'https://example.invalid',
    deployment: const PulsoDeployment(releaseId: 'checkout-2.4.0', environment: 'production'));
```

```kotlin
// Kotlin Multiplatform
val client = Pulso("https://example.invalid", "pk_demo", "ios",
    deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production"), post = post)
```

`createExpoPulso`, `createClient` and `createErrors` take the same `deployment` option.

## Send only what the app knows

Leave out what you are not sure about. Pulso stores it as unknown and never fills it in from another field.

- **Websites and servers** know all three: each deploy builds or starts its own copy. Pass them from CI, for example through environment variables of the build.
- **Store apps** know their release. The same binary goes through testing and then to the store, so a `deploymentId` written into it would be wrong later. Leave it out, and set `environment` only when each environment has its own binary.
- **Expo updates** can move from `preview` to `production` as the same export. An environment written into the JavaScript would keep saying `preview`, so read it from the build. The `updateId` already names the update:

  ```ts
  createExpoPulso({
    endpoint: "https://example.invalid",
    publicKey: "pk_demo",
    // Only when your channels are named after your environments.
    deployment: { releaseId: "checkout-2.4.0", environment: Updates.channel },
  });
  ```

Values are trimmed and upper and lower case count, so `Production` and `production` are two environments. A value that is empty, longer than 80 characters or has square brackets or control characters is left out, not shortened. Never put personal data, tokens or URLs with secrets in them.

`forEnvironment` still chooses the public key of each environment. It does not set `environment` for you.

## What about the commit?

Don't send it from the app. The commit and the hash of the built file belong to the release, and CI knows them. Register them from there, with the same `releaseId` and `deploymentId`, in the [release registry](release-registry.md).

## Where you see it

The latest occurrence of an error in `GET /api/apps/:appId/issues/:issueId`, and the MCP tool that reads it, include `release_id`, `deployment_id` and `environment`. So does the [export of a person's data](privacy.md). In the dashboard, [compare two releases or deployments](release-comparison.md), and narrow both by `environment`. Its other views still group by app version.

## Limits

- Data from before you upgrade the server, or from clients that do not send the fields, stays unknown.
- Crashes, ANRs and hangs that the system reports after a restart have their own version and build but no deployment, because the app may have been updated since. Exceptions that an SDK saves itself before the app closes do have it.
- A session keeps the context of its first event. If an update starts in the middle, read each event instead.
- Feedback and survey answers do not carry these fields. They have the session, when there is one.
- The environment of a purchase, sandbox or production, comes from the store and is a different thing.
- The fields follow the consent of the event they travel in, and Expo updates work without them, without consent and without the SDK.
