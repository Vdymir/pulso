import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { integrationGuide, platforms } from "./guides.ts";
import { generateHelpers, type Language, languages, validatePlan } from "./plan.ts";
import { DOCS } from "./resources.mjs";
import { errorMessage, json, text } from "./result.ts";

export const planSchema = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .describe('Tracking plan as a JSON string or object, e.g. {"purchase_completed": {"product": "string", "price": "number"}}');

/** Tools and resources that need no token: guides, tracking plans, typed events, a test event and the docs. */
export function registerPublicTools(
  server: McpServer,
  { base, version, doFetch }: { base: string; version: string; doFetch: typeof fetch },
): void {
  server.registerTool(
    "pulso_integration_guide",
    {
      title: "Pulso integration guide",
      description: "Step-by-step install, init, tracking, consent, crash collection and flush/lifecycle code for one platform.",
      inputSchema: { platform: z.enum(platforms).describe("Target platform") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ platform }) => text(integrationGuide(platform)),
  );

  server.registerTool(
    "pulso_validate_tracking_plan",
    {
      title: "Validate a tracking plan",
      description:
        "Checks a plan in the protocol/events.json format with the same rules as `bun protocol/events.mjs`: event and property " +
        "names match ^[a-z][a-z0-9_]{0,119}$, properties are required and typed string, number or boolean. Non-blocking " +
        "warnings flag reserved events (campaign_open and autocapture), props ingest drops from them and incompatible types.",
      inputSchema: { plan: planSchema },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ plan }) => {
      const result = validatePlan(plan);
      if (!result.valid) return { ...json(result), isError: true };
      return json({ valid: true, events: result.events, ...(result.warnings && { warnings: result.warnings }) });
    },
  );

  server.registerTool(
    "pulso_generate_typed_events",
    {
      title: "Generate typed event helpers",
      description:
        "Generates the same helper file as `bun protocol/events.mjs` for one language. Helpers are named track_<event> and " +
        "parameters use a p_ prefix; wire names are unchanged. Use kotlin for Android and kmp for Kotlin Multiplatform.",
      inputSchema: { plan: planSchema, language: z.enum(Object.keys(languages) as [Language, ...Language[]]) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ plan, language }) => {
      const result = validatePlan(plan);
      if (!result.valid) return { ...json(result), isError: true };
      const { file, usage, source } = generateHelpers(result.registry, language);
      return {
        content: [
          { type: "text", text: `Save as ${file} in the app and call the helpers, e.g. ${usage}` },
          { type: "text", text: source },
          ...(result.warnings ? [{ type: "text" as const, text: "Warnings:\n- " + result.warnings.join("\n- ") }] : []),
        ],
      };
    },
  );

  server.registerTool(
    "pulso_send_test_event",
    {
      title: "Send a test event",
      description:
        "Sends one protocol v1 track event to POST /v1/ingest with the app's public key and reports whether the server accepted " +
        "it. The event appears in Live. Only uses the public key, never an API token.",
      inputSchema: {
        publicKey: z
          .string()
          .regex(/^pk_[A-Za-z0-9_-]{1,200}$/, "Expected a public key starting with pk_")
          .describe("App public key (pk_…)"),
        name: z.string().min(1).max(120).default("pulso_test").describe("Event name, default pulso_test"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ publicKey, name }) => {
      const event = {
        kind: "track",
        name,
        id: randomUUID(),
        ts: Date.now(),
        anonymousId: "pulso-mcp",
        props: { source: "pulso-mcp" },
        ctx: { platform: "mcp" },
      };
      const body = { sdk: { name: "pulso-mcp", version, language: "typescript", protocol: 1 }, events: [event] };
      let res: Response;
      try {
        res = await doFetch(`${base}/v1/ingest?key=${encodeURIComponent(publicKey)}`, {
          method: "POST",
          headers: { "content-type": "text/plain;charset=UTF-8" },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        return text(`Could not reach Pulso at ${base}: ${errorMessage(error)}`, true);
      }
      const data = (await res.json().catch(() => ({}))) as { accepted?: number; rejected?: number; error?: string };
      const accepted = res.ok && data.accepted === 1;
      return {
        ...json({
          accepted,
          status: res.status,
          counts: res.ok ? { accepted: data.accepted, rejected: data.rejected } : undefined,
          error: res.ok ? undefined : (data.error ?? res.statusText),
          event: { id: event.id, name },
          server: base,
        }),
        isError: !accepted,
      };
    },
  );

  for (const [key, [path, content, description]] of Object.entries(DOCS)) {
    const uri = `pulso://docs/${key}`;
    const mimeType = path.endsWith(".json") ? "application/json" : "text/markdown";
    server.registerResource(key, uri, { title: path, description, mimeType }, () => ({
      contents: [{ uri, mimeType, text: content }],
    }));
  }
}
