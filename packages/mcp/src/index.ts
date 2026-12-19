// Stdio entry point: node --experimental-strip-types src/index.ts
// Configuration: PULSO_URL (default http://localhost:4318) and optional PULSO_ADMIN_TOKEN.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";

try {
  const server = createServer({ url: process.env.PULSO_URL, adminToken: process.env.PULSO_ADMIN_TOKEN });
  await server.connect(new StdioServerTransport());
} catch (error) {
  // stdout carries the protocol, so diagnostics go to stderr.
  console.error(`pulso-mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
