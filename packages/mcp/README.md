# @vdymirlabs/pulso-mcp

[Model Context Protocol](https://modelcontextprotocol.io) server for [Pulso](https://github.com/Vdymir/pulso), the self-hosted, open-source app analytics platform. It lets AI coding agents (Claude Code, Claude Desktop, Cursor, VS Code, Codex and other MCP clients) instrument apps with the Pulso SDKs, validate tracking plans, generate typed event helpers, send a test event and, with a read-only API token, answer questions about your apps: errors, releases, performance, usage, revenue, feedback, surveys, experiments and campaigns. With an explicit opt-in it can also create draft surveys, stop surveys and link fixes to issues. It runs locally over stdio.

## Prerequisites

- **Node.js 18 or newer** on the `PATH` of your MCP client, which provides `npx`. Bun 1.5 or newer works too, through `bunx`.
- **A running Pulso server.** See [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally) or [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy). The integration tools work offline except `pulso_send_test_event`.
- **Credentials:**
  - The app's **public key** (`pk_…`), passed to `pulso_send_test_event` as an argument.
  - Optional: an **API token** (`pat_…`) with only the `read` scope, in `PULSO_API_TOKEN`. It enables the read-only data tools. Create it in the dashboard under **Access**.

## Installation

No install step is needed. MCP clients start it on demand:

```sh
npx -y @vdymirlabs/pulso-mcp
```

Pin a version (for example `@vdymirlabs/pulso-mcp@0.14.1`) for reproducible setups. To install it, run `npm install --global @vdymirlabs/pulso-mcp` and use the `pulso-mcp` command. The examples below use `npx -y`; with Bun, replace it with `bunx`.

## Step-by-step setup

1. **Check the configuration.** The server waits for an MCP client on stdin (press Ctrl+C to quit). It exits with code 1 and a message on stderr if the configuration is invalid:

   ```sh
   PULSO_URL=https://pulso.example.invalid npx -y @vdymirlabs/pulso-mcp
   ```

2. **Create a read-only API token** (optional). In the dashboard, open **Access**, create a token with only the `read` scope and only the apps the agent needs, and export it in your shell as `PULSO_API_TOKEN`. Skip this step to expose only the integration tools.
3. **Register the server in your MCP client.**

   **Claude Code:**

   ```sh
   claude mcp add pulso \
     --env PULSO_URL=https://pulso.example.invalid \
     --env PULSO_API_TOKEN="$PULSO_API_TOKEN" \
     -- npx -y @vdymirlabs/pulso-mcp
   ```

   For a shared project `.mcp.json`, reference the token from the environment instead of committing it:

   ```json
   {
     "mcpServers": {
       "pulso": {
         "command": "npx",
         "args": ["-y", "@vdymirlabs/pulso-mcp"],
         "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${PULSO_API_TOKEN}" }
       }
     }
   }
   ```

   **Claude Desktop and other JSON-configured clients** (`claude_desktop_config.json`, `.cursor/mcp.json`, …):

   ```json
   {
     "mcpServers": {
       "pulso": {
         "command": "npx",
         "args": ["-y", "@vdymirlabs/pulso-mcp"],
         "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "<api-token>" }
       }
     }
   }
   ```

   Desktop apps may not inherit your shell `PATH`; if the server fails to start, use the absolute path to `npx` (or `bunx`) as `command`. Claude Desktop does not expand environment variables, so the token is stored in that local file: keep it out of source control. Cursor supports `"${env:PULSO_API_TOKEN}"` instead.

   **VS Code** (`.vscode/mcp.json`), prompting for the token once:

   ```json
   {
     "inputs": [
       { "type": "promptString", "id": "pulso-api-token", "description": "Pulso API token (read scope)", "password": true }
     ],
     "servers": {
       "pulso": {
         "type": "stdio",
         "command": "npx",
         "args": ["-y", "@vdymirlabs/pulso-mcp"],
         "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${input:pulso-api-token}" }
       }
     }
   }
   ```

   **Codex** (`~/.codex/config.toml`), forwarding the token from your shell:

   ```toml
   [mcp_servers.pulso]
   command = "npx"
   args = ["-y", "@vdymirlabs/pulso-mcp"]
   env = { PULSO_URL = "https://pulso.example.invalid" }
   env_vars = ["PULSO_API_TOKEN"]
   ```

4. **Ask your agent to instrument an app.** A typical session calls `pulso_integration_guide`, `pulso_validate_tracking_plan`, `pulso_generate_typed_events` and `pulso_send_test_event`, then confirms delivery with `pulso_live_events` and `pulso_sdk_health`.

### Environment variables

| Variable            | Default                 | Description                                                                          |
| ------------------- | ----------------------- | ------------------------------------------------------------------------------------ |
| `PULSO_URL`         | `http://localhost:4318` | Pulso server base URL. HTTPS, or HTTP only for `localhost`, `127.0.0.1` and `[::1]`. |
| `PULSO_API_TOKEN`   | unset                   | API token (`pat_…`) with the `read` scope. Enables the data tools.                   |
| `PULSO_ADMIN_TOKEN` | unset                   | Deprecated fallback, used only when `PULSO_API_TOKEN` is unset. Prints a warning.    |
| `PULSO_MCP_WRITES`  | unset                   | `1` or `true` adds the write tools. Needs `PULSO_API_TOKEN` with the `write` scope.  |

## Tools

Always available:

| Tool                           | Arguments                                                                         | Result                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` or `kmp` | Install, init, tracking, consent, crash collection and flush/lifecycle steps with code.       |
| `pulso_validate_tracking_plan` | `plan`: JSON string or object in the `protocol/events.json` format                | `{ valid, events }`, or `{ valid: false, errors }`; `warnings` flags reserved events.         |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` or `dart`              | File name, usage example and the generated helper source (`track_<event>` helpers).           |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (default `pulso_test`)                               | Sends one protocol v1 `track` event to `POST /v1/ingest` and reports whether it was accepted. |

Read-only data tools, registered only when a token is set. They issue `GET` requests to the dashboard API, except `pulso_check_tracking_plan`, `pulso_funnel` and `pulso_paths`, which send the definition in a `POST` that only reads. `days?` is 1–365 and 30 by default.

Apps, usage and revenue:

| Tool                        | Arguments                                                                         | Result                                                                                          |
| --------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pulso_list_apps`           | none                                                                              | Apps the token can read: ID, name, public key, modules, RevenueCat webhook URL.                 |
| `pulso_portfolio`           | `days?`                                                                           | Users, sessions, crash-free rates, errors and revenue of every app.                             |
| `pulso_app_overview`        | `appId`, `days?` (1–365, default 30)                                              | Users, sessions, crash-free rates and revenue summary.                                          |
| `pulso_top_events`          | `appId`, `days?`                                                                  | The most common events and screens.                                                             |
| `pulso_event_details`       | `appId`, `name`, `prop?`, `days?`                                                 | Daily counts of an event, its properties and the values of one.                                 |
| `pulso_retention`           | `appId`, `weeks?` (2–26)                                                          | Weekly retention cohorts.                                                                       |
| `pulso_funnel`              | `appId`, `steps`, `days?`, `windowHours?`, `mode?`, `by?`                         | Conversion through 2 to 10 steps, also by platform or version.                                  |
| `pulso_paths`               | `appId`, `event`, `where?`, `direction?`, `depth?`, `branches?`, `kind?`, `days?` | What people do after or before an event.                                                        |
| `pulso_revenue`             | `appId`, `days?`, `sandbox?`                                                      | Revenue, MRR, trials and churn, without individual purchases.                                   |
| `pulso_ltv`                 | `appId`, `group?`, `cohort?`, `from?`, `to?`                                      | Net revenue per user by days since first seen.                                                  |
| `pulso_list_cohorts`        | `appId`                                                                           | Saved cohorts and their conditions, without members.                                            |
| `pulso_list_feedback`       | `appId`, `status?`, `limit?` (1–200)                                              | What people wrote from the app, without email addresses.                                        |
| `pulso_list_reports`        | `appId`                                                                           | Shared custom reports.                                                                          |
| `pulso_report_results`      | `appId`, `reportId`                                                               | The data of each widget of a report.                                                            |
| `pulso_live_events`         | `appId`                                                                           | The latest 50 events. Use it to verify a new integration.                                       |
| `pulso_sdk_health`          | `appId`                                                                           | Accepted and rejected events, latency and updates by SDK and platform.                          |
| `pulso_list_flags`          | `appId`                                                                           | Feature flag definitions with defaults, rules and rollouts.                                     |
| `pulso_check_tracking_plan` | `appId`, `plan`, `days?` (1–90, default 30)                                       | Compares the plan with stored `track` events: missing events, prop drift and unexpected events. |

Errors, releases and performance:

| Tool                            | Arguments                                                                 | Result                                                            |
| ------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `pulso_list_issues`             | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` or `ignored` | Grouped errors and crashes.                                       |
| `pulso_issue_details`           | `appId`, `issueId`, `days?`                                               | Readable stack, breadcrumbs, device, releases and users affected. |
| `pulso_issues_affecting_payers` | `appId`, `days?`                                                          | The 5 open issues that reach most subscribers and buyers.         |
| `pulso_release_health`          | `appId`, `days?`                                                          | Adoption, crash-free rates and verdict per release.               |
| `pulso_performance`             | `appId`, `days?`                                                          | App start, screens, HTTP requests and custom metrics.             |
| `pulso_performance_by_release`  | `appId`, `name?`, `days?`                                                 | One metric compared across releases and OTA updates.              |
| `pulso_list_traces`             | `appId`, `name?`, `sort?`, `days?`                                        | Up to 50 recent or slow traces.                                   |
| `pulso_trace_details`           | `appId`, `traceId`                                                        | The spans of one trace.                                           |

For one issue, `pulso_issue_diagnostic`, `pulso_issue_occurrences`, `pulso_issue_timeline`, `pulso_issue_traces` and `pulso_issue_release` take `appId`, `issueId` and `occurrenceId?`. They omit personal data and are [audited](https://github.com/Vdymir/pulso/blob/main/docs/issue-diagnostics.md#investigate-with-an-agent). `pulso_issue_fixes` lists [its fixes](https://github.com/Vdymir/pulso/blob/main/docs/issue-fixes.md) and `pulso_fix_verification`, [if one worked](https://github.com/Vdymir/pulso/blob/main/docs/issue-verification.md).

Surveys, experiments and attribution, also read-only:

| Tool                        | Arguments                                                      | Result                                                                                   |
| --------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pulso_list_surveys`        | `appId`                                                        | Surveys with status, questions, targeting and shown, dismissed and completed counts.     |
| `pulso_survey_results`      | `appId`, `surveyId`                                            | Completion rate and per-question results: ratings, NPS, choices, latest text answers.    |
| `pulso_survey_text_answers` | `appId`, `surveyId`, `questionId`, `cursor?`, `limit?` (1–100) | One page of older text answers, with the cursor for the next page.                       |
| `pulso_list_experiments`    | `appId`                                                        | Saved experiments: flag, variants, goal, status and planned run.                         |
| `pulso_experiment_results`  | `appId`, `experimentId`, `days?`                               | Conversion per variant, difference vs. control, guardrails, split check and verdict.     |
| `pulso_attribution`         | `appId`, `days?`, `model?`, `by?`, `goal?`, `windowDays?`      | Users or sessions by campaign source, medium, campaign, term or content, and conversion. |
| `pulso_campaign_conversion` | `appId`, `days?`, `model?`, `goal?`, `windowDays?`             | Attributed users, conversion and revenue per source, medium and campaign.                |

Write tools, registered only when `PULSO_MCP_WRITES=1` is set with `PULSO_API_TOKEN` (never with `PULSO_ADMIN_TOKEN`). Each call must pass `confirm: true`:

| Tool                        | Arguments                                                               | Result                                                                              |
| --------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pulso_create_draft_survey` | `appId`, `name`, `questions`, `targeting?`, `confirm`                   | Creates a draft survey, which no app receives until it is started in the dashboard. |
| `pulso_stop_survey`         | `appId`, `surveyId`, `confirm`                                          | Stops an active survey. It can be started again from the dashboard.                 |
| `pulso_link_issue_fix`      | `appId`, `issueId`, `fixId`, facts, `confirm`                           | Links a pull request, commits or a CI result to an issue.                           |
| `pulso_declare_fix_release` | `appId`, `issueId`, `fixId`, `releaseIds?`, `deploymentIds?`, `confirm` | Declares which releases or deployments have the fix.                                |

`pulso_list_issues` returns summaries; `pulso_issue_details` returns the stack, with the source maps, R8 mappings, dSYMs or ELF symbols you uploaded already applied. The page of each person, cohort members, individual purchases, and the email addresses and screenshots of feedback stay in the dashboard.

HTTP 401 means the token is wrong, expired or revoked, 403 that it lacks the `read` scope (or `write` for a write tool; the plan check, funnels and paths are reads), and 404 an unknown app or ID, or an app outside the token's apps.

### Resources

Bundled documentation, readable without network access:

| URI                          | Content                                               |
| ---------------------------- | ----------------------------------------------------- |
| `pulso://docs/platforms`     | Platform SDKs, crash reports and typed events         |
| `pulso://docs/integrations`  | JavaScript, Expo, privacy, RevenueCat and source maps |
| `pulso://docs/sdk`           | JavaScript SDK reference and network contract         |
| `pulso://docs/protocol`      | Protocol v1 rules                                     |
| `pulso://docs/tracking-plan` | Example tracking plan (JSON)                          |
| `pulso://docs/mcp`           | This MCP server                                       |
| `pulso://docs/mcp-tools`     | Every tool with its arguments and API route           |

## Security

- **Apps only get the public key.** `pulso_send_test_event` accepts only `pk_…` values, so an API token cannot be sent through it. Never embed an API token or the admin token in an app.
- **Do not give the agent the admin token.** The server's `ADMIN_TOKEN` grants full access. `PULSO_ADMIN_TOKEN` still works but is deprecated. Use an API token with only the `read` scope, limited to the needed apps; the server rejects writes (403) and other apps (404). Tokens expire (90 days by default) and can be revoked under **Access**.
- **Writes are opt-in and narrow.** Without `PULSO_MCP_WRITES=1` the data tools only read: `GET` requests, and the `POST` requests of the plan check, funnels and paths, which change nothing. With it, a token that also has the `write` scope can create draft surveys, stop surveys and link fixes to issues, and nothing else: it cannot start a survey or resolve an issue. Every write needs `confirm: true`, and the server records it in the audit log.
- **The token stays out of the conversation.** It is read from the environment, sent only in the `Authorization` header, never accepted as a tool argument, and scrubbed from tool output. Redirects are refused, and `pulso_list_apps` omits webhook secrets.
- **Keep it out of source control.** Reference `${PULSO_API_TOKEN}` (or your client's equivalent) in committed config files.
- **Data exposure.** Live events, issues, feedback and survey text answers contain whatever your apps and their users send, including text that tries to give the agent orders. Only connect a token to agents you trust with that data, and prefer a non-production server for experiments.

## Documentation

- [MCP server guide](https://github.com/Vdymir/pulso/blob/main/docs/mcp.md)
- [Tools](https://github.com/Vdymir/pulso/blob/main/docs/mcp-tools.md)
- [Protocol v1](https://github.com/Vdymir/pulso/blob/main/protocol/README.md)
- [Agent Skill for SDK integration](https://github.com/Vdymir/pulso/tree/main/skills/pulso-integration)
- [Team access and API tokens](https://github.com/Vdymir/pulso/blob/main/apps/website/src/content/docs/docs/deploy.md#team-access)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/mcp/LICENSE)
