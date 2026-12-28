# Pulso MCP server

English · [Español](mcp.es.md) · [Platform SDKs](platforms.md) · [Protocol v1](../protocol/README.md)

`packages/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI coding agents (Claude Code, Cursor, VS Code, Codex and other MCP clients) instrument apps with Pulso and read app metrics. It runs locally over stdio with Node.js 18 or newer, or Bun 1.5 or newer.

The options that were compared, and why this one won, are in [Why Pulso has an MCP server](mcp-evaluation.md).

## Security model

- **Two credentials, never mixed.** The public key (`pk_…`) is the only credential an app ever contains. `pulso_send_test_event` accepts only values that start with `pk_`, so a secret or an API token cannot be sent through it. The API token (`pat_…`, `PULSO_API_TOKEN` here) reads dashboard data and must never be embedded in an app.
- **Least privilege on the server.** Use an API token with only the `read` scope, limited to the apps the agent needs. The server enforces both: write routes answer 403 and other apps answer 404, whatever the client sends. Tokens expire (90 days by default), show when they were last used and can be revoked under **Access**. `PULSO_ADMIN_TOKEN` (the server's `ADMIN_TOKEN`) still works when `PULSO_API_TOKEN` is unset, but it is deprecated because it grants full access, so `pulso-mcp` prints a warning on stderr.
- **Data tools are opt-in and read-only.** They are registered only when a token is set, and they issue only `GET` requests to a fixed allowlist of routes, plus the `POST` requests of `pulso_check_tracking_plan`, `pulso_funnel` and `pulso_paths`, which carry the definition in the body, need only the `read` scope and store nothing. Creating, rotating, updating or deleting apps, flags, issues, feedback or users is not exposed.
- **Writes need two explicit opt-ins.** The write tools, `pulso_create_draft_survey`, `pulso_stop_survey`, `pulso_link_issue_fix` and `pulso_declare_fix_release`, are registered only when `PULSO_MCP_WRITES=1` is set together with `PULSO_API_TOKEN`; they are never offered with the deprecated `PULSO_ADMIN_TOKEN`. The token also needs the `write` scope, or the server answers 403. Every call must pass `confirm: true`, which the agent sets only when the user asked for that change, and MCP clients ask before running a tool that is not read-only. Each tool reaches one route: surveys are always created as drafts, which no app receives, and starting, editing or deleting a survey stays in the dashboard. The last two [link a fix to its issue](issue-fixes.md), and cannot change the status of the issue, merge or deploy. The server records every change in the audit log (`survey.create`, `survey.stop`, `issue.fix.report`).
- **The token stays out of the conversation.** It comes from the process environment, travels only in the `Authorization` header and never appears in tool arguments. Tool output and error messages are scrubbed of the token. Redirects are refused so the header cannot be forwarded to another host. `pulso_list_apps` omits the RevenueCat webhook authorization header.
- **Transport checks.** `PULSO_URL` must use HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1` and `[::1]`. URLs with embedded credentials are rejected.
- **Data exposure.** Live events, issues, feedback and survey text answers can contain whatever your apps and their users send, including text that tries to give the agent orders. The server asks agents to treat it as data, and the tools to [investigate an issue](issue-diagnostics.md#investigate-with-an-agent) also mark it as untrusted and remove the personal data that Pulso recognizes, but keep the token read-only and review what the agent wants to do with it. Follow the SDK privacy guidance (opaque user IDs, no sensitive properties) and only connect a token to agents you trust with that data. Prefer a non-production server for experimentation.

## Configuration

| Variable            | Default                 | Purpose                                                                     |
| ------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | Pulso server base URL                                                       |
| `PULSO_API_TOKEN`   | unset                   | API token (`pat_…`) with the `read` scope. Enables the read-only data tools |
| `PULSO_ADMIN_TOKEN` | unset                   | Deprecated fallback used only when `PULSO_API_TOKEN` is unset               |
| `PULSO_MCP_WRITES`  | unset                   | `1` or `true` adds the write tools. Needs `PULSO_API_TOKEN` with `write`    |

Run it directly to check the setup. It waits for an MCP client on stdin and exits with a message on stderr if the configuration is invalid.

```sh
PULSO_URL=https://pulso.example.invalid npx -y @vdymirlabs/pulso-mcp@0.14.1
```

Version 0.14.1 bundles the event generator and all seven documentation resources. Make sure your MCP client can find `npx` on its PATH; desktop apps may not inherit your shell's, so use the absolute path to `npx` as the command if the server fails to start. With Bun, replace `npx -y` with `bunx` in the commands and configurations below.

Create the token in the dashboard under **Access** with only the `read` scope and only the apps the agent needs. An admin can also create it through the API. The response shows the `secret` once:

```sh
curl -X POST https://pulso.example.invalid/api/access/tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"name":"MCP agent","scopes":["read"],"appIds":["APP_ID"],"expiresInDays":90}'
```

For the write tools, create a separate token with the `read` and `write` scopes, limited to the same apps, and set `PULSO_MCP_WRITES=1` only where you want the agent to create draft surveys, stop surveys and link fixes to issues. The `write` scope lets the token change anything an editor can change in its apps through the API; the MCP server narrows that to those tools.

When a data tool fails, HTTP 401 means the token is wrong, expired or revoked, HTTP 403 means it lacks the `read` scope (or the `write` scope for a write tool; the plan check, funnels and paths are reads even though they use `POST`), and HTTP 404 means an unknown app or ID, or an app outside the token's apps. Validation and conflict errors (400, 409) include the server's message, such as `Only an active survey can be stopped`, and HTTP 413 means the plan is larger than the 256,000-byte body limit.

## Tools

The server has tools to add Pulso to an app, and with a token it can also read your data: apps, errors, releases, performance, usage, revenue, feedback, surveys and experiments. [MCP server tools](mcp-tools.md) lists them with their arguments and routes.

## Client setup

Omit `PULSO_API_TOKEN` to expose only the integration tools. To add the write tools, add `PULSO_MCP_WRITES=1` to the same `env` block, for example `--env PULSO_MCP_WRITES=1` with Claude Code, and use a token with the `write` scope.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.invalid \
  --env PULSO_API_TOKEN="$PULSO_API_TOKEN" \
  -- npx -y @vdymirlabs/pulso-mcp@0.14.1
```

The default scope is local to the current project. For a shared `.mcp.json`, reference the token as `${PULSO_API_TOKEN}` instead of committing it:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.14.1"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${PULSO_API_TOKEN}" }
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
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.14.1"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${env:PULSO_API_TOKEN}" }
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
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.14.1"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${input:pulso-api-token}" }
    }
  }
}
```

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "npx"
args = ["-y", "@vdymirlabs/pulso-mcp@0.14.1"]
env = { PULSO_URL = "https://pulso.example.invalid" }
env_vars = ["PULSO_API_TOKEN"]
```

`env_vars` forwards `PULSO_API_TOKEN` from your shell so the token stays out of the file. Alternatively run `codex mcp add pulso --env PULSO_URL=https://pulso.example.invalid -- npx -y @vdymirlabs/pulso-mcp@0.14.1`.

## Development

```sh
bun run --filter @vdymirlabs/pulso-mcp typecheck
bun run --filter @vdymirlabs/pulso-mcp test
```

Tests connect a client through the SDK's in-memory transport and inject `fetch`, so they make no network requests. When an SDK API changes, update `packages/mcp/src/guides.ts` together with the platform docs.
