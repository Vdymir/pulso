# Pulso MCP server

English · [Español](mcp.es.md) · [Platform SDKs](platforms.md) · [Protocol v1](../protocol/README.md)

`packages/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI coding agents (Claude Code, Cursor, VS Code, Codex and other MCP clients) instrument apps with Pulso and read app metrics. It runs locally over stdio with Bun 1.5 or newer.

## Evaluation

### Why MCP is worth it for Pulso

Agents that integrate an analytics SDK fail in predictable ways: they guess API names from other products, invent event names that drift between platforms, never check that events reach the server and cannot see whether a release made things worse. Pulso supports seven client targets with different initialization, consent and crash APIs, so a generic answer is usually wrong for at least one of them.

An MCP server fixes this with tools that agents discover automatically and call with validated arguments:

- **Accurate integration code.** Guides are maintained next to the SDKs and cover installation, initialization, tracking, consent, crash collection and lifecycle for each platform.
- **One source of truth for event names.** Validation and code generation reuse `protocol/events.mjs`, so agent output matches what CI checks.
- **A closed feedback loop.** The agent sends a real test event with the public key and, with an admin token, confirms it in Live and SDK Health.
- **Grounded questions about production.** Read-only tools answer questions such as "which issues regressed in the last 7 days?" from real data instead of guesses.

### Alternatives considered

| Option                     | Strengths                                                                                                                                                   | Limits for Pulso                                                                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill or instructions only | No process to run. Good for workflow and conventions.                                                                                                       | Static text. Cannot validate a plan, generate code deterministically, send a test event or read live data. Content can go stale per client.                                                          |
| OpenAPI document only      | `protocol/openapi.yaml` already describes the SDK API.                                                                                                      | Covers the wire protocol, not SDK usage. Agents would call HTTP directly with no guardrails, and the admin API would need the token in the agent's context with write and delete endpoints in reach. |
| CLI (`packages/cli`)       | Works in any terminal and CI. Already handles project setup and source maps.                                                                                | Agents must know it exists and parse human-oriented output. No discovery, typed inputs or resource browsing.                                                                                         |
| **MCP server**             | Discoverable typed tools, structured results, docs as resources, one configuration for every MCP client. Admin access is narrowed to a read-only allowlist. | One more local process to configure.                                                                                                                                                                 |

### Decision

Build the MCP server and keep the other pieces as complements. The MCP server is the agent-facing surface for integration and verification. Skills describe when and why to call its tools. The CLI stays the human and CI tool for setup and source map uploads. OpenAPI stays the protocol contract. The server reuses repository code (`protocol/events.mjs`, the docs) instead of duplicating it, and it calls only existing HTTP routes, so it needs no server changes.

## Security model

- **Two credentials, never mixed.** The public key (`pk_…`) is the only credential an app ever contains. `pulso_send_test_event` accepts only values that start with `pk_`, so a secret or the admin token cannot be sent through it. The admin token (`ADMIN_TOKEN` on the server, `PULSO_ADMIN_TOKEN` here) grants full dashboard access and must never be embedded in an app.
- **Admin tools are opt-in and read-only.** They are registered only when `PULSO_ADMIN_TOKEN` is set, and they issue only `GET` requests to a fixed allowlist of routes. Creating, rotating, updating or deleting apps, flags, issues, feedback or users is not exposed.
- **The token stays out of the conversation.** It comes from the process environment, travels only in the `Authorization` header and never appears in tool arguments. Tool output and error messages are scrubbed of the token. Redirects are refused so the header cannot be forwarded to another host. `pulso_list_apps` omits the RevenueCat webhook authorization header.
- **Transport checks.** `PULSO_URL` must use HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1` and `[::1]`. URLs with embedded credentials are rejected.
- **Data exposure.** Live events and issues can contain whatever properties your apps send. Follow the SDK privacy guidance (opaque user IDs, no sensitive properties) and only connect the admin token to agents you trust with that data. Prefer a non-production server for experimentation.

## Configuration

| Variable            | Default                 | Purpose                           |
| ------------------- | ----------------------- | --------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | Pulso server base URL             |
| `PULSO_ADMIN_TOKEN` | unset                   | Enables the read-only admin tools |

Run it directly to check the setup. It waits for an MCP client on stdin and exits with a message on stderr if the configuration is invalid.

```sh
bun install --frozen-lockfile
PULSO_URL=https://pulso.example.com bun packages/mcp/src/index.ts
```

The server reads `protocol/events.mjs` and the docs from the repository, so run it from a checkout of this repository.

## Tool reference

| Tool                           | Arguments                                                                          | Result                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` or `kmp`  | Markdown with install, initialize, track, consent, errors and crashes, and flush and lifecycle steps with code     |
| `pulso_validate_tracking_plan` | `plan`: JSON string or object in the [events.json](../protocol/events.json) format | `{ valid, events }` or `{ valid: false, errors }` listing every invalid event                                      |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` or `dart`               | File name and usage, then the exact source `bun protocol/events.mjs` writes                                        |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (default `pulso_test`)                                | `{ accepted, status, counts, event }`. Sends one protocol v1 `track` event to `POST /v1/ingest` as SDK `pulso-mcp` |

Admin tools, registered only with `PULSO_ADMIN_TOKEN`:

| Tool                 | Arguments                                                                 | Admin route                                       |
| -------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| `pulso_list_apps`    | none                                                                      | `GET /api/apps` without webhook secrets           |
| `pulso_app_overview` | `appId`, `days?` (1–365, default 30)                                      | `GET /api/apps/:appId/overview`                   |
| `pulso_live_events`  | `appId`                                                                   | `GET /api/apps/:appId/live`, the latest 50 events |
| `pulso_list_issues`  | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` or `ignored` | `GET /api/apps/:appId/issues`                     |
| `pulso_sdk_health`   | `appId`                                                                   | `GET /api/apps/:appId/sdk-health`                 |
| `pulso_list_flags`   | `appId`                                                                   | `GET /api/apps/:appId/flags`                      |

Resources: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan` and `pulso://docs/mcp`.

A typical agent session: call `pulso_integration_guide`, write the plan and run `pulso_validate_tracking_plan`, add the output of `pulso_generate_typed_events` to the app, call `pulso_send_test_event`, then confirm with `pulso_live_events` and `pulso_sdk_health`.

## Client setup

Replace `/path/to/pulso` with the absolute path of your checkout. Omit `PULSO_ADMIN_TOKEN` to expose only the integration tools.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.com \
  --env PULSO_ADMIN_TOKEN="$PULSO_ADMIN_TOKEN" \
  -- bun /path/to/pulso/packages/mcp/src/index.ts
```

The default scope is local to the current project. For a shared `.mcp.json`, reference the token as `${PULSO_ADMIN_TOKEN}` instead of committing it:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${PULSO_ADMIN_TOKEN}" }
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
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${env:PULSO_ADMIN_TOKEN}" }
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json`. VS Code prompts for the token once and stores it securely:

```json
{
  "inputs": [{ "type": "promptString", "id": "pulso-admin-token", "description": "Pulso admin token", "password": true }],
  "servers": {
    "pulso": {
      "type": "stdio",
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${input:pulso-admin-token}" }
    }
  }
}
```

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "bun"
args = ["/path/to/pulso/packages/mcp/src/index.ts"]
env = { PULSO_URL = "https://pulso.example.com" }
env_vars = ["PULSO_ADMIN_TOKEN"]
```

`env_vars` forwards `PULSO_ADMIN_TOKEN` from your shell so the token stays out of the file. Alternatively run `codex mcp add pulso --env PULSO_URL=https://pulso.example.com -- bun /path/to/pulso/packages/mcp/src/index.ts`.

## Development

```sh
bun run --filter @pulso/mcp typecheck
bun run --filter @pulso/mcp test
```

Tests connect a client through the SDK's in-memory transport and inject `fetch`, so they make no network requests. When an SDK API changes, update `packages/mcp/src/guides.ts` together with the platform docs.
