# Protocol changelog

## 1.26.0

Added Remote Config ([README](README.md#remote-config)). `GET /v1/config` answers the values published for one app and environment, with its own public key (`pck_…`) in `x-pulso-config-key`, and 304 when the `If-None-Match` still matches. A `json` value is an object or an array. Clients take the last 200 even when its `version` is lower, because the server may have been restored from a backup. Flags and experiments stay the same.

## 1.25.0

Documented what happens when the server runs out of disk ([README](README.md#a-full-disk)). `/v1/ingest`, `/v1/feedback` and `/v1/surveys/responses` may answer 503 with `Retry-After` before they read the body, and clients keep their queue as they already did. `/v1/traces` and `/v1/logs` stop earlier, with the new refusals `disk_full` and `unavailable` and the new rejection `disk_full` for logs under `error`. `GET /backend-telemetry` also has `telemetry`, with what is wrong with the file of the spans and logs, and the routes that read them answer 503 with `problem` while it cannot be read. `GET /health?background=1` also has `disk`. The SDK health has at most 200 rows per app and the rest together as `others`, and the reports of releases have at most 20 platforms and `omittedPlatforms`. No SDK change, and answers without those cases stay the same.

## 1.24.0

Added logs of backends ([backend-logs.md](backend-logs.md)). `POST /v1/logs` takes standard OTLP over HTTP in Protobuf, with the credentials of the traces. A credential writes logs only when `logs` is one of its `signals`, and the ones from before write only traces. `PATCH /api/apps/:appId/backend-credentials/:id` changes that, and what is stored of the logs. The read-only routes `GET …/backend-logs` and `GET …/backend-log-groups` search them and count similar ones. The credentials, the state of the reception and the export of a person only got new optional fields. A credential without the signal is a 403 that says so; a credential could only write traces before, so no sender sees another status. New schemas: `backendCredentialChange.json`, `backendLogs.json` and `backendLogGroups.json`. No SDK change.

## 1.23.0

Added traces from the app to the backend ([distributed-traces.md](distributed-traces.md)). `perf` events of `http.request` may have `propagated`, which says whether the client gave the request a `traceparent`. Clients send it only when the app lists origins, and older ones stay valid. The read-only admin route `GET /api/apps/:appId/distributed-traces/:traceId` joins the requests of the app with the spans of its backends. The diagnostic package of an issue, the impact of an incident, the trace of an app, the timeline of a session and the export of a person only got new optional fields. New schema: `distributedTrace.json`.

[fixtures/trace-propagation.json](fixtures/trace-propagation.json) has the cases of when to send `traceparent`, which every SDK now runs.

## 1.22.0

Added traces of backends ([backend-traces.md](backend-traces.md)). `POST /v1/traces` takes standard OTLP over HTTP in Protobuf from the OpenTelemetry SDKs and the Collector, with a credential for backends and without CORS. Admin routes under `/api/apps/:appId` manage those credentials and read the traces, the operations and the state of the reception. Without a credential nothing is accepted. New schemas: `backendCredential.json`, `backendRotation.json`, `backendCredentials.json`, `backendTelemetry.json`, `backendTraces.json`, `backendTrace.json` and `backendOperations.json`. No SDK change: clients never call these routes, and the spans of the apps stay apart. The surveys section of the README moved to [surveys.md](surveys.md).

## 1.21.0

Added external probes ([probes.md](probes.md)), which watch the server itself from another machine. `POST /v1/probe/report` takes, with the credential of one probe, that it is alive and the outages of Pulso that it saw. Admin routes under `/api/probes` add, change and delete probes. `GET /health?background=1` also says whether alerts and monitors go on; without the parameter the answer is the same as before. New schemas: `probeReport.json`, `probe.json` and `probes.json`. No SDK change: clients never call these routes.

## 1.20.0

Added the impact of a service incident on the apps ([incident-impact.md](incident-impact.md)): the read-only admin route `GET /api/apps/:appId/service-incidents/:id/impact` compares requests, errors, crashes and flows with the same hours of the days before, and says how strong the evidence is, what is against it and what is missing. `GET` and `PUT /api/apps/:appId/services/:id/telemetry` keep which requests go to a service, and `GET /api/apps/:appId/issues/:issueId/service-incidents` lists the incidents in which an issue happened. `GET /service-incidents` takes `from` and `to`. New schemas: `incidentImpact.json`, `serviceTelemetry.json`, `serviceTelemetryChange.json` and `issueServiceIncidents.json`. No SDK or wire change: the answer comes from the `http.request` spans, errors, sessions and events that clients already send.

## 1.19.0

Added the incidents of monitored services and their maintenance ([service-incidents.md](service-incidents.md)): admin routes under `/api/apps/:appId/service-incidents` and `/api/apps/:appId/maintenance`. An incident goes from the first failure to the first success of a monitor, keeps apart the time that nobody looked, and takes an acknowledgement and notes. Alert rules have a new kind, `service`, with `environment`, `reminders` and `certificates`. Monitors also have `incident` and `maintenanceUntil`. External incidents do not change. New schemas: `serviceIncidents.json`, `serviceIncident.json`, `serviceIncidentNote.json`, `maintenance.json`, `maintenanceWindow.json` and `maintenanceChange.json`. No SDK or wire change: clients never call these routes.

## 1.18.0

Added the history of monitors ([monitors.md](monitors.md#history)): the read-only admin route `GET /api/apps/:appId/monitors/:id/history` gives the time up, down and unknown, the latency and the errors by reason, by hour or by day of UTC, for one target at a time. Monitors also have `certificate`, with the validity and the dates of the last TLS certificate that a check saw. New schema: `monitorHistory.json`. No SDK or wire change: clients never call these routes.

## 1.17.0

Added backend services by environment and HTTP monitors that check them from the server ([monitors.md](monitors.md)): admin routes under `/api/apps/:appId/services` and `/api/apps/:appId/monitors`. They only reach public addresses unless whoever runs the server allows others, and answer with a state (`up`, `down`, `unknown` or `paused`) and the last results, whose reasons are a closed list. New schemas: `service.json`, `monitor.json`, `services.json` and `monitorStatus.json`. No SDK or wire change: clients never call these routes.

## 1.16.0

Added the verification of a fix ([issue-verification.md](issue-verification.md)): the read-only admin route `GET /api/apps/:appId/issues/:issueId/fixes/:fixId/verification` says, for each platform, whether an issue happens less in code with the fix, among the people who reached the same flow, and what is missing to say more. `PATCH` on the same path corrects that flow and dismisses possible successors of the issue. Nothing of it changes the status of the issue or the attempt. New schemas: `issueFixReview.json` and `issueFixVerification.json`. No SDK or wire change: the answer comes from the `ctx`, screens and events that clients already send.

## 1.15.0

Added the fix attempts of an issue ([issue-fix.md](issue-fix.md)): admin routes where CI, a person or an agent reports the reproduction, regression test, pull request, commit and CI result of a fix, and where Pulso says which registered releases and deployments have that exact commit. What clients report is kept apart from what Pulso checked, and an attempt never changes the status of the issue. New schemas: `issueFix.json` and `issueFixes.json`. No SDK or wire change: clients never call these routes.

## 1.14.0

Extended [issue diagnostics](issue-diagnostic.md) for agents that read them through the MCP server. `GET /api/apps/:appId/issues/:issueId/diagnostic` takes `occurrence`, to describe another occurrence than the latest, and `maxBytes`, to ask for a smaller package. The new read-only admin route `GET /api/apps/:appId/issues/:issueId/occurrences` lists a few occurrences that stand for the rest, with the same cleaning and audit entry. New schema: `issueOccurrences.json`. Without the new parameters, packages are the same as before. No SDK or wire change: clients never call these routes.

## 1.13.0

Added issue diagnostics ([issue-diagnostic.md](issue-diagnostic.md)): the read-only admin route `GET /api/apps/:appId/issues/:issueId/diagnostic`, a versioned JSON document to investigate an issue outside Pulso. It keeps recorded facts, inferences and confirmed reproductions apart, marks telemetry as untrusted, takes only known fields and cleans their text again. New schema: `issueDiagnostic.json`, the first one that describes an answer instead of a request. No SDK or wire change: clients never call this route.

## 1.12.0

Added rollout policies ([ota-policies.md](ota-policies.md)): admin routes to approve and revoke automatic pauses of the gradual rollouts of a channel, and to read what Pulso decided after each check. Every channel is manual until somebody approves it, so nothing changes by default. A policy can only pause, once for each update, and never publishes or signs anything. New schema: `otaPolicy.json`. No SDK or wire change: clients never call these routes.

## 1.11.0

Added release recommendations ([release-recommendation.md](release-recommendation.md)): admin routes that say whether to continue, observe, investigate, pause or consider a rollback of a release, with the evidence, its doubts and the checks of the update to go back to. They never change a rollout. The thresholds belong to each app, and people can write down incidents outside the app. Alert rules have a new kind, `release`, with `minAction`. New schemas: `releaseRecommendation.json`, `recommendationSettings.json` and `externalIncident.json`. No SDK or wire change: clients never call these routes.

## 1.10.0

Added release comparisons ([release-comparison.md](release-comparison.md)): the read-only admin routes `POST /api/apps/:appId/release-comparison` and `GET /api/apps/:appId/release-comparison/options`. They compare two versions, builds, OTA updates, releases or deployments by the `ctx` of the events that were already stored. New schema: `releaseComparison.json`. No SDK or wire change: clients send the same events and never call these routes.

## 1.9.0

Added gradual rollouts of Expo OTA updates ([ota.md](ota.md#rollouts)). `POST /api/apps/:appId/ota/updates` takes an optional `rollout`, and `PUT /api/apps/:appId/ota/updates/:id/rollout` raises, pauses, resumes or cancels it. New schema: `otaRollout.json`. The server reads the `EAS-Client-ID` header that stock `expo-updates` clients already send, only to choose the group, and stores nothing about it. Updates in admin answers have `rollout`, null when they were for everyone, and `current` and `/ota/active` now mean what everyone receives, which is the same as before without rollouts. Servers that support them answer `rollouts: true` in `GET /api/apps/:appId/ota`: older ones ignore the field and would offer the update to everyone. No SDK or wire change.

## 1.8.0

Added the release registry ([release-registry.md](release-registry.md)): admin routes where CI registers the commit and files behind a `releaseId`, and what each `deploymentId` put on each platform, and where anyone with access reads it back. It also defines the `artifactId` of an Expo export, which is a folder, and what [promoting an Expo update](ota.md#publishing) to another channel keeps and changes, with the existing routes. New schemas: `release.json` and `deployment.json`. API tokens have a new permission, `releases`, limited to chosen apps. No SDK or wire change: clients keep sending the same `ctx`, and never call these routes.

## 1.7.0

Added three optional `ctx` fields to every event, `releaseId`, `deploymentId` and `environment`, and defined what they and the existing build and OTA fields mean ([deployment-context.md](deployment-context.md)). A missing value is unknown and is never derived from another field. The document also maps commits, artifacts, services and traces, which clients do not send in `ctx`. Older servers ignore the new fields, so clients can send them unconditionally.

Servers now also store `buildNumber`, `runtimeVersion`, `updateId` and `channel` with events, sessions, errors and performance. Clients already sent them, but most were not kept.

## 1.6.0

Added over-the-air updates for Expo apps with the Expo Updates v1 protocol ([ota.md](ota.md)): `GET /v1/updates/:appId`, its immutable assets and the admin routes that publish signed manifests. New schemas: `otaManifest.json` and `otaPublish.json`. Off by default for every app. API tokens for publishing have their own permission, `ota`, limited to chosen apps. No SDK change: the client is the stock `expo-updates` library.

## 1.5.0

`app.start` now counts from the start of the process when the client can tell it apart from a prewarm or a background launch ([README](README.md#app-start)). Two attributes explain the value: `source` (`process`, `sdk_init`, `navigation` or `custom`) and `beforeSdkMs`, the part before the client existed, sent only with `process`. Clients no longer send `app.start` for background launches or for automatic values over three minutes. No schema change: `attrs` already accepts them, and older servers store them as sent. Values from different sources are not comparable, and events without `source` count from the SDK start.

## 1.4.0

Documented ingest limits ([README](README.md#throttling)): `/v1/ingest`, `/v1/feedback` and `/v1/surveys/responses` may answer 429 with `Retry-After` in whole seconds, and clients pause those queues until then. No body or schema change. Clients already keep their queue on 429, so older versions lose nothing sooner than before.

## 1.3.0

Added the tracking plan format as a schema, `trackingPlan.json`, and the read-only admin route `POST /api/apps/:appId/plan-check` ([README](README.md#tracking-plans)), whose body follows `planCheck.json`. It compares a plan with stored `track` events and returns counts only. No client change: SDKs never call it.

Added [reserved.mjs](reserved.mjs), a shared catalog of reserved `track` events (`campaign_open`, `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked`) with the props and types ingest keeps, and `isReservedEvent(name)`. The tracking plan generator prints warnings for reserved names, dropped props and incompatible types, and fails on them only with `--strict`. No wire or schema change, and generated helpers are unchanged.

## 1.2.0

Added opt-in autocapture ([README](README.md#autocapture)). Automatic screens are ordinary `screen` events. Lifecycle and web clicks use the reserved `track` events `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` and `element_clicked`, whose props are limited to the listed fields: strings trimmed and cut to 100 characters, without `@` or `://`. The server keeps only those props. No schema change: these are ordinary `track` and `screen` events, and older servers store them as sent.

Added headless surveys: `POST /v1/surveys` returns the surveys a client may show (platform, minimum app version, a stable sample bucket and identities that already completed or dismissed them decide), and `POST /v1/surveys/responses` records one `shown`, `dismissed` or `completed` outcome, idempotent by its client `id`, with answers checked against the survey's questions. New schemas: `surveys.json` and `surveyResponse.json`. Older servers answer both routes with 404, which clients treat as "no surveys".

Documented two more native stack formats that the server symbolicates with uploaded ELF files: Android native library frames as `at <library> + 0x<offset> {<GNU build ID>}`, and Flutter's non-symbolic Dart traces (`build_id` line and `#NN abs … virt …` frames) from `--split-debug-info` builds. No schema change: `stack` stays free text.

Android SDKs now fill `stack` and `message` of `AndroidNativeCrash` errors from the tombstone of the crash (Android 12+): the crashing thread's frames in that format, and the signal, cause and abort message. Older SDKs keep sending these errors without a stack.

## 1.1.0

Added optional W3C trace context to `perf` events: `traceId` (32 lowercase hex), `spanId` and `parentSpanId` (16 lowercase hex, never all zeros) and `status` (`ok` or `error`). A span ends at `ts` and lasts `value` milliseconds. Reserved names: `app.start` (attribute `type`: `cold` or `warm`), `screen.load` (attribute `screen`) and `http.request` (attributes `method`, `host`, `path` without query, `status`). Servers older than 1.1.0 ignore the new fields, so clients can send them unconditionally.

Added the reserved `campaign_open` track event for campaign attribution. It uses existing `track` props, so the wire format and schemas do not change.

Documented the native stack frame format (Apple `at <image> + 0x<offset> {<UUID>}`, Android Java frames with `ctx.buildNumber`) that the server uses to symbolicate with R8 mappings and dSYMs. No schema change: `stack` stays free text.

## 1.0.0

Formalized the v1 event, flag and feedback contracts. Added optional client metadata.
