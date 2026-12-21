#!/usr/bin/env node
// Stdio entry point: bun src/index.ts in development. The published bundle (dist/index.js) runs on Node.js or Bun.
// Configuration: PULSO_URL (default http://localhost:4318) and optional PULSO_API_TOKEN, an API token (pat_…)
// with the read scope. The deprecated PULSO_ADMIN_TOKEN still works when PULSO_API_TOKEN is unset. PULSO_MCP_WRITES=1
// adds the write tools; they need PULSO_API_TOKEN with the write scope.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, credentialsFromEnv } from "./server.ts";

try {
  const { warning, ...credentials } = credentialsFromEnv(process.env);
  // stdout carries the protocol, so diagnostics go to stderr.
  if (warning) console.error(`pulso-mcp: ${warning}`);
  const server = createServer({ url: process.env.PULSO_URL, ...credentials });
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(`pulso-mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
