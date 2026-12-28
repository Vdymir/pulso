# Execution and deployment context

Every event may say what was running when it happened, in its optional `ctx` object. The fields join telemetry to code and deployments without asking clients to send CI metadata. All are strings of up to 80 characters, all are optional, and a missing one means unknown.

| Field            | Identifies                                                                                                  | Who knows it                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `platform`       | The platform that runs the app                                                                              | The SDK                                  |
| `appVersion`     | The version people see. Release reports group by it                                                         | The binary                               |
| `buildNumber`    | One binary of that version                                                                                  | The binary                               |
| `runtimeVersion` | The native interface that an Expo update needs                                                              | `expo-updates`                           |
| `updateId`       | The Expo update that is running, as in its signed manifest                                                  | `expo-updates`                           |
| `channel`        | The Expo channel that the build asks for updates                                                            | `expo-updates`                           |
| `releaseId`      | The logical release: one name for everything that ships together, over platforms, builds and deployments    | The app declares it                      |
| `deploymentId`   | One rollout of a release to one environment. Deploying again, even the same artifact, is another deployment | The app declares it, when it can know it |
| `environment`    | Where it was deployed, such as `production`, `staging` or `preview`                                         | The app declares it                      |

## Rules

- **Never guess.** Clients send only what the app declares or the platform reports, and servers never derive one field from another: a `channel` is not an `environment`, and an `appVersion` is not a `releaseId`.
- **Whole values.** `releaseId`, `deploymentId` and `environment` are trimmed and compared with case. Clients leave out a value that is empty, longer than 80 characters or has square brackets or control characters. They never shorten it, because a cut ID could name another release. Brackets are excluded because redaction leaves markers such as `[email]`, which would join unrelated releases. A server stores such a marker as unknown and, as with the other fields, rejects an event with a value over the limit.
- **Reports of an earlier process.** Native crashes, ANRs and hangs collected after a restart carry the version and build of the process that failed when the system reports them, and no `releaseId`, `deploymentId` or `environment`. The app may have been updated in between.
- **Queued events** keep the context they were recorded with.
- **Consent.** The context travels only inside events, so it follows the consent of each one: analytics, crashes and performance. It never identifies a person, and must not be used to. Expo update requests do not depend on it, on consent or on the SDK.
- **Purchases are apart.** The `SANDBOX` or `PRODUCTION` environment of RevenueCat events says which store processed a purchase. It is stored with the purchase, and neither value is used to fill or filter the other.

Feedback, surveys and flags are unchanged. Feedback and survey outcomes carry a `sessionId` that leads to the context of the session.

## Storage

The server stores the context in columns of the same name in snake case (`release_id`, `deployment_id`, …) with events, sessions, errors and performance. A session keeps the context of the first event received for it, as it does with `platform` and `app_version`, so read the event itself when an update may have run in the middle. Rows stored before protocol 1.7.0 have `NULL` where nothing was kept. They are not filled in later.

Older servers ignore the new fields, so clients can send them unconditionally.

## Provenance from CI

`commitSha` (the full commit) and `artifactId` (the SHA-256 of the file that was built) are facts about a release, not about an event. Clients never send them. CI knows them, and will register them once per release, with the same `releaseId` and `deploymentId` that the app declares. Pulso has no registry yet, so today CI only has to choose stable IDs and keep its own record of them.

| Pulso          | Where CI finds it                                            | GitHub Actions                                     | OpenTelemetry                 |
| -------------- | ------------------------------------------------------------ | -------------------------------------------------- | ----------------------------- |
| `releaseId`    | The tag, or the name of the release                          | `GITHUB_REF_NAME` on a tag                         | None                          |
| `deploymentId` | The ID that the host or the deploy job gives to this rollout | `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`, together | `deployment.id`               |
| `environment`  | The target of the deploy job                                 | The `environment` of the job                       | `deployment.environment.name` |
| `commitSha`    | The commit that was built                                    | `GITHUB_SHA`                                       | `vcs.ref.head.revision`       |
| `artifactId`   | The SHA-256 of the IPA, AAB, web bundle or Expo export       | A step that hashes the file                        | None                          |

On a pull request, `GITHUB_SHA` is a temporary merge commit. Use the head commit of the branch instead.

## Services and traces

| Pulso                    | Meaning                                                                          | W3C or OpenTelemetry                                      |
| ------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `traceId`                | One operation across the app and its services                                    | `trace-id` of `traceparent`, 32 lowercase hex characters  |
| `spanId`, `parentSpanId` | One step of that operation, and the step that started it                         | `parent-id` of `traceparent`, 16 lowercase hex characters |
| `serviceName`            | The service that did the work. Reserved: clients and `/v1/ingest` do not have it | `service.name`                                            |
| `appVersion`             | The version of the app or the service                                            | `service.version`                                         |

Trace fields belong to `perf` events, not to `ctx`, and say nothing about a deployment by themselves: a trace crosses services with their own releases. Until Pulso receives backend traces, the app identifies itself with its public key and `platform`, and `serviceName` is not stored anywhere.
