# Pulso MCP server

English · [Español](mcp.es.md) · [Platform SDKs](platforms.md) · [Protocol v1](../protocol/README.md)

`packages/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI coding agents (Claude Code, Cursor, VS Code, Codex and other MCP clients) instrument apps with Pulso and read app metrics. It runs locally over stdio with Node.js 18 or newer, or Bun 1.5 or newer.

## Evaluation

### Why MCP is worth it for Pulso

Agents that integrate an analytics SDK fail in predictable ways: they guess API names from other products, invent event names that drift between platforms, never check that events reach the server and cannot see whether a release made things worse. Pulso supports seven client targets with different initialization, consent and crash APIs, so a generic answer is usually wrong for at least one of them.

An MCP server fixes this with tools that agents discover automatically and call with validated arguments:

- **Accurate integration code.** Guides are maintained next to the SDKs and cover installation, initialization, tracking, consent, crash collection and lifecycle for each platform.
- **One source of truth for event names.** Validation and code generation reuse `protocol/generate-events.mjs`, so agent output matches what CI checks.
- **A closed feedback loop.** The agent sends a real test event with the public key and, with a read-only API token, confirms it in Live and SDK Health.
- **Grounded questions about production.** Read-only tools answer questions such as "which issues regressed in the last 7 days?", "what is the NPS of the checkout survey?" or "which campaign converts best?" from real data instead of guesses.

### Alternatives considered

| Option                     | Strengths                                                                                                                                                                                                 | Limits for Pulso                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill or instructions only | No process to run. Good for workflow and conventions.                                                                                                                                                     | Static text. Cannot validate a plan, generate code deterministically, send a test event or read live data. Content can go stale per client.                                                          |
| OpenAPI document only      | `protocol/openapi.yaml` already describes the SDK API.                                                                                                                                                    | Covers the wire protocol, not SDK usage. Agents would call HTTP directly with no guardrails, and the admin API would need the token in the agent's context with write and delete endpoints in reach. |
| CLI (`packages/cli`)       | Works in any terminal and CI. Already handles project setup and source maps.                                                                                                                              | Agents must know it exists and parse human-oriented output. No discovery, typed inputs or resource browsing.                                                                                         |
| **MCP server**             | Discoverable typed tools, structured results, docs as resources, one configuration for every MCP client. Admin access is narrowed to an allowlist that is read-only unless writes are explicitly enabled. | One more local process to configure.                                                                                                                                                                 |

### Decision

Build the MCP server and keep the other pieces as complements. The MCP server is the agent-facing surface for integration and verification. Skills describe when and why to call its tools. The CLI stays the human and CI tool for setup and source map uploads. OpenAPI stays the protocol contract. The server reuses repository code (`protocol/generate-events.mjs`, the docs) instead of duplicating it, and it calls only existing HTTP routes, so it needs no server changes.

## Security model

- **Two credentials, never mixed.** The public key (`pk_…`) is the only credential an app ever contains. `pulso_send_test_event` accepts only values that start with `pk_`, so a secret or an API token cannot be sent through it. The API token (`pat_…`, `PULSO_API_TOKEN` here) reads dashboard data and must never be embedded in an app.
- **Least privilege on the server.** Use an API token with only the `read` scope, limited to the apps the agent needs. The server enforces both: write routes answer 403 and other apps answer 404, whatever the client sends. Tokens expire (90 days by default), show when they were last used and can be revoked under **Access**. `PULSO_ADMIN_TOKEN` (the server's `ADMIN_TOKEN`) still works when `PULSO_API_TOKEN` is unset, but it is deprecated because it grants full access, so `pulso-mcp` prints a warning on stderr.
- **Data tools are opt-in and read-only.** They are registered only when a token is set, and they issue only `GET` requests to a fixed allowlist of routes, plus one `POST` that only reads: `pulso_check_tracking_plan` sends the plan in the body of `POST /api/apps/:appId/plan-check`, which needs the `read` scope and stores nothing. Creating, rotating, updating or deleting apps, flags, issues, feedback or users is not exposed.
- **Writes need two explicit opt-ins.** The two write tools, `pulso_create_draft_survey` and `pulso_stop_survey`, are registered only when `PULSO_MCP_WRITES=1` is set together with `PULSO_API_TOKEN`; they are never offered with the deprecated `PULSO_ADMIN_TOKEN`. The token also needs the `write` scope, or the server answers 403. Every call must pass `confirm: true`, which the agent sets only when the user asked for that change, and MCP clients ask before running a tool that is not read-only. Each tool reaches one route: surveys are always created as drafts, which no app receives, and starting, editing or deleting a survey stays in the dashboard. The server records both changes in the audit log (`survey.create`, `survey.stop`).
- **The token stays out of the conversation.** It comes from the process environment, travels only in the `Authorization` header and never appears in tool arguments. Tool output and error messages are scrubbed of the token. Redirects are refused so the header cannot be forwarded to another host. `pulso_list_apps` omits the RevenueCat webhook authorization header.
- **Transport checks.** `PULSO_URL` must use HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1` and `[::1]`. URLs with embedded credentials are rejected.
- **Data exposure.** Live events, issues and survey text answers can contain whatever your apps and their users send. Follow the SDK privacy guidance (opaque user IDs, no sensitive properties) and only connect a token to agents you trust with that data. Prefer a non-production server for experimentation.

## Configuration

| Variable            | Default                 | Purpose                                                                     |
| ------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | Pulso server base URL                                                       |
| `PULSO_API_TOKEN`   | unset                   | API token (`pat_…`) with the `read` scope. Enables the read-only data tools |
| `PULSO_ADMIN_TOKEN` | unset                   | Deprecated fallback used only when `PULSO_API_TOKEN` is unset               |
| `PULSO_MCP_WRITES`  | unset                   | `1` or `true` adds the write tools. Needs `PULSO_API_TOKEN` with `write`    |

Run it directly to check the setup. It waits for an MCP client on stdin and exits with a message on stderr if the configuration is invalid.

```sh
PULSO_URL=https://pulso.example.com npx -y @vdymirlabs/pulso-mcp@0.5.1
```

Version 0.5.1 bundles the event generator and all six documentation resources. Make sure your MCP client can find `npx` on its PATH; desktop apps may not inherit your shell's, so use the absolute path to `npx` as the command if the server fails to start. With Bun, replace `npx -y` with `bunx` in the commands and configurations below.

Create the token in the dashboard under **Access** with only the `read` scope and only the apps the agent needs. An admin can also create it through the API. The response shows the `secret` once:

```sh
curl -X POST https://pulso.example.com/api/access/tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"name":"MCP agent","scopes":["read"],"appIds":["APP_ID"],"expiresInDays":90}'
```

For the write tools, create a separate token with the `read` and `write` scopes, limited to the same apps, and set `PULSO_MCP_WRITES=1` only where you want the agent to create draft surveys and stop surveys. The `write` scope lets the token change anything an editor can change in its apps through the API; the MCP server narrows that to the two tools.

When a data tool fails, HTTP 401 means the token is wrong, expired or revoked, HTTP 403 means it lacks the `read` scope (or the `write` scope for a write tool; `pulso_check_tracking_plan` is a read even though it uses `POST`), and HTTP 404 means an unknown app or ID, or an app outside the token's apps. Validation and conflict errors (400, 409) include the server's message, such as `Only an active survey can be stopped`, and HTTP 413 means the plan is larger than the 256,000-byte body limit.

## Tool reference

| Tool                           | Arguments                                                                          | Result                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` or `kmp`  | Markdown with install, initialize, track, consent, errors and crashes, and flush and lifecycle steps with code     |
| `pulso_validate_tracking_plan` | `plan`: JSON string or object in the [events.json](../protocol/events.json) format | `{ valid, events, warnings? }` or `{ valid: false, errors, warnings? }` listing every invalid event                |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` or `dart`               | File name and usage, then the exact source `bun protocol/generate-events.mjs` writes                               |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (default `pulso_test`)                                | `{ accepted, status, counts, event }`. Sends one protocol v1 `track` event to `POST /v1/ingest` as SDK `pulso-mcp` |

Both plan tools add non-blocking `warnings`, only when there are any, for reserved events (`campaign_open` and the autocapture events), props that ingest drops from them and incompatible types, with the same text as `bun protocol/events.mjs`. `pulso_generate_typed_events` returns them as a third text block after the source.

Data tools, registered only with a token:

| Tool                        | Arguments                                                                                           | Dashboard API route                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_apps`           | none                                                                                                | `GET /api/apps`, only the token's apps, without webhook secrets                                                        |
| `pulso_app_overview`        | `appId`, `days?` (1–365, default 30)                                                                | `GET /api/apps/:appId/overview`                                                                                        |
| `pulso_live_events`         | `appId`                                                                                             | `GET /api/apps/:appId/live`, the latest 50 events                                                                      |
| `pulso_list_issues`         | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` or `ignored`                           | `GET /api/apps/:appId/issues`                                                                                          |
| `pulso_sdk_health`          | `appId`                                                                                             | `GET /api/apps/:appId/sdk-health`                                                                                      |
| `pulso_list_flags`          | `appId`                                                                                             | `GET /api/apps/:appId/flags`                                                                                           |
| `pulso_check_tracking_plan` | `appId`, `plan` (JSON string or object, 1–200 events of up to 50 props), `days?` (1–90, default 30) | `POST /api/apps/:appId/plan-check` with `{ plan, days? }`: missing events, prop drift and unexpected events. Read-only |

Surveys, experiments and attribution, also read-only and registered with a token:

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

`pulso_check_tracking_plan` validates the plan with the same rules as `pulso_validate_tracking_plan` and the server's size limits (at most 200 events of 50 props each, in a body of at most 256,000 bytes) before it sends anything, so an invalid plan never reaches the server. The answer is the server's comparison as is: `summary`, one entry per planned event with `status` `ok`, `drift` or `missing`, and the `unexpected` events outside the plan. It needs a Pulso server that has the plan check route; an older one answers 404.

Write tools, registered only with `PULSO_API_TOKEN` and `PULSO_MCP_WRITES=1`. Both require `confirm: true`:

| Tool                        | Arguments                                             | Dashboard API route                                                               |
| --------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `pulso_create_draft_survey` | `appId`, `name`, `questions`, `targeting?`, `confirm` | `POST /api/apps/:appId/surveys`. Returns the new draft; start it in the dashboard |
| `pulso_stop_survey`         | `appId`, `surveyId`, `confirm`                        | `POST /api/apps/:appId/surveys/:surveyId/stop`. 409 unless the survey is active   |

`questions` and `targeting` use the [survey definition](surveys.md#api): 1 to 10 questions of type `rating`, `nps`, `single`, `multiple` or `text` with unique IDs, and optional `event`, `platforms`, `minAppVersion` and `sample`. For example:

```json
{
  "appId": "APP_ID",
  "name": "Checkout feedback",
  "questions": [
    { "id": "nps", "type": "nps", "prompt": "How likely are you to recommend us?", "required": true },
    { "id": "why", "type": "text", "prompt": "Anything else?" }
  ],
  "targeting": { "event": "checkout_completed", "sample": 50 },
  "confirm": true
}
```

Resources: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan` and `pulso://docs/mcp`.

A typical agent session: call `pulso_integration_guide`, write the plan and run `pulso_validate_tracking_plan`, add the output of `pulso_generate_typed_events` to the app, call `pulso_send_test_event`, then confirm with `pulso_live_events` and `pulso_sdk_health`.

## Client setup

Omit `PULSO_API_TOKEN` to expose only the integration tools. To add the write tools, add `PULSO_MCP_WRITES=1` to the same `env` block, for example `--env PULSO_MCP_WRITES=1` with Claude Code, and use a token with the `write` scope.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.com \
  --env PULSO_API_TOKEN="$PULSO_API_TOKEN" \
  -- npx -y @vdymirlabs/pulso-mcp@0.5.1
```

The default scope is local to the current project. For a shared `.mcp.json`, reference the token as `${PULSO_API_TOKEN}` instead of committing it:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.5.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${PULSO_API_TOKEN}" }
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in the project or `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.5.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${env:PULSO_API_TOKEN}" }
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json`. VS Code prompts for the token once and stores it securely:

```json
{
  "inputs": [
    { "type": "promptString", "id": "pulso-api-token", "description": "Pulso API token (read scope)", "password": true }
  ],
  "servers": {
    "pulso": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.5.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${input:pulso-api-token}" }
    }
  }
}
```

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "npx"
args = ["-y", "@vdymirlabs/pulso-mcp@0.5.1"]
env = { PULSO_URL = "https://pulso.example.com" }
env_vars = ["PULSO_API_TOKEN"]
```

`env_vars` forwards `PULSO_API_TOKEN` from your shell so the token stays out of the file. Alternatively run `codex mcp add pulso --env PULSO_URL=https://pulso.example.com -- npx -y @vdymirlabs/pulso-mcp@0.5.1`.

## Development

```sh
bun run --filter @vdymirlabs/pulso-mcp typecheck
bun run --filter @vdymirlabs/pulso-mcp test
```

Tests connect a client through the SDK's in-memory transport and inject `fetch`, so they make no network requests. When an SDK API changes, update `packages/mcp/src/guides.ts` together with the platform docs.
