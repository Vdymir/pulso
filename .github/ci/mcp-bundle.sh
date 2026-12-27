#!/usr/bin/env bash
# MCP clients launch the published bin with `npx`, so the bundle must start under plain Node.
set -euo pipefail
bun run --filter @vdymirlabs/pulso-mcp prepack
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"ci","version":"0"}}}' |
  node packages/mcp/dist/index.js | grep '"serverInfo":{"name":"pulso"'
