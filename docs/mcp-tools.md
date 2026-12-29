# MCP server tools

English · [Español](mcp-tools.es.md) · [Pulso MCP server](mcp.md) · [Tracking plans](../protocol/README.md)

Every tool of the [Pulso MCP server](mcp.md), with its arguments and API route. With them, an AI agent can add Pulso to an app and answer questions about your apps.

Ask in your own words and the agent picks the tools. For example:

- "How are my apps doing this week?" starts with `pulso_portfolio`.
- "What is the crash that affects most people, and why does it happen?" uses `pulso_list_issues` and `pulso_issue_diagnostic`.
- "Is 3.2.1 better than 3.2.0?" uses `pulso_release_health` and `pulso_performance_by_release`.
- "Where do people drop off before they subscribe?" uses `pulso_top_events`, `pulso_funnel` and `pulso_paths`.

## Integration tools

Always available, without a token:

| Tool                           | Arguments                                                                          | Result                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` or `kmp`  | Markdown with install, initialize, track, consent, errors and crashes, and flush and lifecycle steps with code     |
| `pulso_validate_tracking_plan` | `plan`: JSON string or object in the [events.json](../protocol/events.json) format | `{ valid, events, warnings? }` or `{ valid: false, errors, warnings? }` listing every invalid event                |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` or `dart`               | File name and usage, then the exact source `bun protocol/generate-events.mjs` writes                               |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (default `pulso_test`)                                | `{ accepted, status, counts, event }`. Sends one protocol v1 `track` event to `POST /v1/ingest` as SDK `pulso-mcp` |

Both plan tools add non-blocking `warnings`, only when there are any, for reserved events (`campaign_open` and the autocapture events), props that ingest drops from them and incompatible types, with the same text as `bun protocol/events.mjs`. `pulso_generate_typed_events` returns them as a third text block after the source.

## Data tools

Read-only, and registered only with a token. `days?` is always 1–365 and 30 by default.

### Apps, usage and revenue

| Tool                        | Arguments                                                                                                                                                                 | Dashboard API route                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_apps`           | none                                                                                                                                                                      | `GET /api/apps`, only the token's apps and their [modules](modules.md), without webhook secrets                        |
| `pulso_portfolio`           | `days?`                                                                                                                                                                   | `GET /api/portfolio`: users, sessions, crash-free rates, errors and revenue of every app of the token                  |
| `pulso_app_overview`        | `appId`, `days?` (1–365, default 30)                                                                                                                                      | `GET /api/apps/:appId/overview`                                                                                        |
| `pulso_top_events`          | `appId`, `days?`                                                                                                                                                          | `GET /api/apps/:appId/events`: the 100 most common events and screens                                                  |
| `pulso_event_details`       | `appId`, `name`, `prop?`, `days?`                                                                                                                                         | `GET /api/apps/:appId/events/:name`: daily counts, property names and the 20 most common values of `prop`              |
| `pulso_retention`           | `appId`, `weeks?` (2–26, default 8)                                                                                                                                       | `GET /api/apps/:appId/retention`: weekly cohorts                                                                       |
| `pulso_funnel`              | `appId`, `steps` (2–10), `days?`, `windowHours?` (1–2160, default 24), `mode?`: `closed` or `open`, `by?`: `platform` or `app_version`                                    | `POST /api/apps/:appId/funnel`, or `/funnel/breakdown` with `by`. Read-only                                            |
| `pulso_paths`               | `appId`, `event`, `where?`, `direction?`: `forward` or `backward`, `depth?` (1–6, default 3), `branches?` (1–10, default 5), `kind?`: `all`, `screen` or `track`, `days?` | `POST /api/apps/:appId/paths`, at most 150 nodes. Read-only                                                            |
| `pulso_revenue`             | `appId`, `days?`, `sandbox?`                                                                                                                                              | `GET /api/apps/:appId/revenue`, without individual purchases                                                           |
| `pulso_ltv`                 | `appId`, `group?`: `week`, `month` or `platform`, `cohort?`, `from?`, `to?` (YYYY-MM-DD)                                                                                  | `GET /api/apps/:appId/revenue/ltv`: net revenue per user by days since first seen                                      |
| `pulso_list_cohorts`        | `appId`                                                                                                                                                                   | `GET /api/apps/:appId/cohorts`: names and conditions, without members                                                  |
| `pulso_list_feedback`       | `appId`, `status?`: `new`, `planned`, `done` or `dismissed`, `limit?` (1–200, default 50)                                                                                 | `GET /api/apps/:appId/feedback`, without email addresses or screenshots                                                |
| `pulso_list_reports`        | `appId`                                                                                                                                                                   | `GET /api/apps/:appId/reports`: shared custom reports                                                                  |
| `pulso_report_results`      | `appId`, `reportId`                                                                                                                                                       | `GET /api/apps/:appId/reports/:reportId/data`: the data of each widget                                                 |
| `pulso_live_events`         | `appId`                                                                                                                                                                   | `GET /api/apps/:appId/live`, the latest 50 events                                                                      |
| `pulso_sdk_health`          | `appId`                                                                                                                                                                   | `GET /api/apps/:appId/sdk-health`                                                                                      |
| `pulso_list_flags`          | `appId`                                                                                                                                                                   | `GET /api/apps/:appId/flags`                                                                                           |
| `pulso_check_tracking_plan` | `appId`, `plan` (JSON string or object, 1–200 events of up to 50 props), `days?` (1–90, default 30)                                                                       | `POST /api/apps/:appId/plan-check` with `{ plan, days? }`: missing events, prop drift and unexpected events. Read-only |

### Errors, releases and performance

| Tool                            | Arguments                                                                 | Dashboard API route                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_issues`             | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` or `ignored` | `GET /api/apps/:appId/issues`                                                                                                         |
| `pulso_issue_details`           | `appId`, `issueId`, `days?`                                               | `GET /api/apps/:appId/issues/:issueId`: the latest occurrence with its readable stack, and the releases, platforms and users affected |
| `pulso_issues_affecting_payers` | `appId`, `days?`                                                          | `GET /api/apps/:appId/payer-alerts`: the 5 open issues that reach most subscribers and buyers                                         |
| `pulso_release_health`          | `appId`, `days?`                                                          | `GET /api/apps/:appId/release-health`: adoption, crash-free rates and verdict per release                                             |
| `pulso_performance`             | `appId`, `days?`                                                          | `GET /api/apps/:appId/performance`: start, screens, HTTP and custom metrics                                                           |
| `pulso_performance_by_release`  | `appId`, `name?` (default `app.start`), `days?`                           | `GET /api/apps/:appId/performance/releases`: one metric per release and over-the-air update                                           |
| `pulso_list_traces`             | `appId`, `name?`, `sort?`: `recent` or `slow`, `days?`                    | `GET /api/apps/:appId/traces`: up to 50 traces                                                                                        |
| `pulso_trace_details`           | `appId`, `traceId`                                                        | `GET /api/apps/:appId/traces/:traceId`: its spans, at most the 200 longest                                                            |

Stacks are readable when the app's source maps, R8 mappings, dSYMs or ELF symbols are uploaded, as in the dashboard. Times are epoch milliseconds and days are UTC.

Some data stays in the dashboard on purpose: the page of each person, the members of a cohort, individual purchases, and the email addresses and screenshots of feedback. Results are cut to a size that an agent can read; when something is left out, the result says how much (`omittedNodes`, `omittedSpans`).

### Investigate an issue

With `appId`, `issueId` and `occurrenceId?`, without personal data and with facts apart from inferences. [What each one answers](issue-diagnostics.md#investigate-with-an-agent).

| Tool                                                                   | Route, under `/api/apps/:appId`                                 |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- |
| `pulso_issue_diagnostic` (also `days?`, 1–90)                          | `GET /issues/:issueId/diagnostic`, 48 KiB at most               |
| `pulso_issue_occurrences` (`limit?`, 1–10, instead of `occurrenceId?`) | `GET /issues/:issueId/occurrences`                              |
| `pulso_issue_timeline`, `pulso_issue_traces`                           | A part of `/diagnostic`                                         |
| `pulso_issue_release`                                                  | A part of `/diagnostic`, `GET /releases/:id` and `/deployments` |

`pulso_issue_fixes` (`appId`, `issueId`, `fixId?`) gives the 5 newest [fix attempts](issue-fixes.md), from `GET /issues/:issueId/fixes`. `pulso_fix_verification` (the same, with `fixId`) says [whether one worked](issue-verification.md), from `/fixes/:fixId/verification`.

`pulso_list_services` (`appId`, `environment?`) gives the state of the [backend services](service-monitors.md), from `GET /services`, and `pulso_monitor_details` (`appId`, `monitorId`) one monitor with its last results, from `GET /monitors/:id`. `pulso_monitor_history` (`appId`, `monitorId`, `days?`, `target?`) gives its [availability and latency](service-history.md), from `GET /monitors/:id/history`. `pulso_list_service_incidents` (`appId`, `state?`, `monitorId?`, `limit?`, `before?`), `pulso_service_incident` (`appId`, `incidentId`) and `pulso_list_maintenance` (`appId`) read [their incidents and maintenance](service-incidents.md), from the routes of the same name.

Prefer the issue tools to `pulso_issue_details` and `pulso_trace_details`, which return text as the app sent it. The [audit log](audit-log.md) records each call.

### Surveys, experiments and attribution

| Tool                        | Arguments                                                                                                                                         | Dashboard API route                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_surveys`        | `appId`                                                                                                                                           | `GET /api/apps/:appId/surveys`, with status, questions, targeting and outcome counts                                 |
| `pulso_survey_results`      | `appId`, `surveyId`                                                                                                                               | `GET /api/apps/:appId/surveys/:surveyId/results`: completion rate, ratings, NPS, choices and the latest text answers |
| `pulso_survey_text_answers` | `appId`, `surveyId`, `questionId`, `cursor?`, `limit?` (1–100, default 20)                                                                        | `GET /api/apps/:appId/surveys/:surveyId/answers/:questionId`, one page of older text answers                         |
| `pulso_list_experiments`    | `appId`                                                                                                                                           | `GET /api/apps/:appId/experiments/saved`                                                                             |
| `pulso_experiment_results`  | `appId`, `experimentId`, `days?`                                                                                                                  | `GET /api/apps/:appId/experiments/saved/:experimentId/results`: variants, guardrails, split check and verdict        |
| `pulso_attribution`         | `appId`, `days?`, `model?`: `first_user` or `session`, `by?`: `source`, `medium`, `campaign`, `term` or `content`, `goal?`, `windowDays?` (1–365) | `GET /api/apps/:appId/attribution`                                                                                   |
| `pulso_campaign_conversion` | `appId`, `days?`, `model?`, `goal?`, `windowDays?`                                                                                                | `GET /api/apps/:appId/attribution/conversion`: users, conversion and revenue per campaign                            |

See [Surveys](surveys.md), [Experiments](experiments.md) and [Campaign attribution](attribution.md) for what each field means.

### Tracking plan check

`pulso_check_tracking_plan` validates the plan with the same rules as `pulso_validate_tracking_plan` and the server's size limits (at most 200 events of 50 props each, in a body of at most 256,000 bytes) before it sends anything, so an invalid plan never reaches the server. The answer is the server's comparison as is: `summary`, one entry per planned event with `status` `ok`, `drift` or `missing`, and the `unexpected` events outside the plan. It needs a Pulso server that has the plan check route; an older one answers 404.

## Write tools

Registered only with `PULSO_API_TOKEN` and `PULSO_MCP_WRITES=1`. All require `confirm: true`:

| Tool                        | Arguments                                             | Dashboard API route                                                               |
| --------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `pulso_create_draft_survey` | `appId`, `name`, `questions`, `targeting?`, `confirm` | `POST /api/apps/:appId/surveys`. Returns the new draft; start it in the dashboard |
| `pulso_stop_survey`         | `appId`, `surveyId`, `confirm`                        | `POST /api/apps/:appId/surveys/:surveyId/stop`. 409 unless the survey is active   |

`questions` and `targeting` use the [survey definition](surveys.md#api): 1 to 10 questions and optional targeting. For example:

```json
{
  "appId": "APP_ID",
  "name": "Checkout feedback",
  "questions": [{ "id": "nps", "type": "nps", "prompt": "How likely are you to recommend us?", "required": true }],
  "targeting": { "event": "checkout_completed", "sample": 50 },
  "confirm": true
}
```

Two more [link a fix to its issue](issue-fixes.md) with `PATCH /api/apps/:appId/issues/:issueId/fixes/:fixId`. No tool changes the status of an issue.

- `pulso_link_issue_fix`: `appId`, `issueId`, `fixId`, `affectedCommit?`, `repository?`, `pullRequestUrl?`, `fixCommit?`, `ci?`, `revision?`, `confirm`. 409 if it would replace a value without `revision`.
- `pulso_declare_fix_release`: `appId`, `issueId`, `fixId`, `releaseIds?`, `deploymentIds?`, `confirm`. It only adds.

## Resources and typical session

Resources: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan`, `pulso://docs/mcp` and `pulso://docs/mcp-tools`.

A typical agent session: call `pulso_integration_guide`, write the plan and run `pulso_validate_tracking_plan`, add the output of `pulso_generate_typed_events` to the app, call `pulso_send_test_event`, then confirm with `pulso_live_events` and `pulso_sdk_health`.
