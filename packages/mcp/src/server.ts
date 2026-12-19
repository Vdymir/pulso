import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { integrationGuide, platforms } from "./guides.ts";
import { generateHelpers, languages, validatePlan, type Language } from "./plan.ts";

export const VERSION = "0.1.0";
export const DEFAULT_URL = "http://localhost:4318";

export interface ServerOptions {
  /** Pulso server base URL. https, or http for localhost only. Defaults to http://localhost:4318. */
  url?: string;
  /** Optional API token (pat_…) with the read scope. When set, the read-only data tools are registered. */
  apiToken?: string;
  /** @deprecated Use apiToken with a read-scoped token. ADMIN_TOKEN still works but grants full access. */
  adminToken?: string;
  /** Injected for tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export const TOKEN_ENV = "PULSO_API_TOKEN";
export const LEGACY_TOKEN_ENV = "PULSO_ADMIN_TOKEN";

/**
 * Picks the credential from the environment: PULSO_API_TOKEN, or the deprecated PULSO_ADMIN_TOKEN.
 * Returns a warning for stderr when the deprecated variable is used or ignored.
 */
export function credentialsFromEnv(env: Record<string, string | undefined>): Pick<ServerOptions, "apiToken" | "adminToken"> & {
  warning?: string;
} {
  const apiToken = env[TOKEN_ENV]?.trim() || undefined;
  const adminToken = env[LEGACY_TOKEN_ENV]?.trim() || undefined;
  if (apiToken)
    return adminToken
      ? { apiToken, warning: `${LEGACY_TOKEN_ENV} is ignored because ${TOKEN_ENV} is set. Remove it.` }
      : { apiToken };
  if (adminToken)
    return {
      adminToken,
      warning:
        `${LEGACY_TOKEN_ENV} is deprecated and grants full access. Create an API token with only the read scope ` +
        `(dashboard → Access) and set it as ${TOKEN_ENV}.`,
    };
  return {};
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Returns the normalized base URL or throws if it is not https (or http on localhost). */
export function resolveBaseUrl(raw: string = DEFAULT_URL): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("PULSO_URL is not a valid URL");
  }
  if (url.username || url.password) throw new Error("PULSO_URL must not contain credentials");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)))
    throw new Error("PULSO_URL must use https (http is only allowed for localhost)");
  return (url.origin + url.pathname).replace(/\/+$/, "");
}

const DOCS = {
  platforms: ["docs/platforms.md", "Platform SDKs, crash reports and typed events"],
  integrations: ["docs/integrations.md", "JavaScript, Expo, privacy, RevenueCat and source maps"],
  sdk: ["docs/sdk.md", "JavaScript SDK reference and network contract"],
  protocol: ["protocol/README.md", "Protocol v1 rules"],
  "tracking-plan": ["protocol/events.json", "Example tracking plan"],
  mcp: ["docs/mcp.md", "This MCP server"],
} as const;
const REPO_ROOT = new URL("../../../", import.meta.url);

const text = (value: string, isError = false): CallToolResult => ({ content: [{ type: "text", text: value }], isError });
const json = (value: unknown) => text(JSON.stringify(value, null, 2));
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createServer(options: ServerOptions = {}): McpServer {
  const base = resolveBaseUrl(options.url || DEFAULT_URL);
  const apiToken = options.apiToken?.trim() || undefined;
  const token = apiToken ?? (options.adminToken?.trim() || undefined);
  const tokenEnv = apiToken ? TOKEN_ENV : LEGACY_TOKEN_ENV;
  const doFetch = options.fetch ?? fetch;
  // Defense in depth: the token only travels in a header, but never let it reach tool output.
  const redact = (value: string) => (token ? value.split(token).join("[redacted]") : value);

  const server = new McpServer(
    { name: "pulso", version: VERSION },
    {
      instructions:
        "Pulso is self-hosted app analytics. To instrument an app: pulso_integration_guide for the platform, " +
        "pulso_validate_tracking_plan and pulso_generate_typed_events for typed events, then pulso_send_test_event " +
        "with the app's public key (pk_…). Apps only ever receive the public key, never an API token or the admin token." +
        (token ? " Read-only data tools (pulso_list_apps and friends) inspect live data." : ""),
    },
  );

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

  const planSchema = z
    .union([z.string(), z.record(z.string(), z.unknown())])
    .describe('Tracking plan as a JSON string or object, e.g. {"purchase_completed": {"product": "string", "price": "number"}}');

  server.registerTool(
    "pulso_validate_tracking_plan",
    {
      title: "Validate a tracking plan",
      description:
        "Checks a plan in the protocol/events.json format with the same rules as `bun protocol/events.mjs`: event and property " +
        "names match ^[a-z][a-z0-9_]{0,119}$, properties are required and typed string, number or boolean.",
      inputSchema: { plan: planSchema },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ plan }) => {
      const result = validatePlan(plan);
      return result.valid ? json({ valid: true, events: result.events }) : { ...json(result), isError: true };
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
      const body = { sdk: { name: "pulso-mcp", version: VERSION, language: "typescript", protocol: 1 }, events: [event] };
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

  for (const [key, [path, description]] of Object.entries(DOCS)) {
    const uri = `pulso://docs/${key}`;
    const mimeType = path.endsWith(".json") ? "application/json" : "text/markdown";
    server.registerResource(key, uri, { title: path, description, mimeType }, async () => ({
      contents: [{ uri, mimeType, text: await readFile(new URL(path, REPO_ROOT), "utf8") }],
    }));
  }

  if (!token) return server;

  // Read-only dashboard API. Only GET endpoints are reachable; write and delete routes are never exposed.
  const hints: Record<number, string> = {
    401: ` (check ${tokenEnv}: the token is wrong, expired or revoked)`,
    403: " (the token lacks the read scope)",
    404: " (unknown app ID, or the token is limited to other apps)",
  };
  const get = async (path: string, query: Record<string, string | number | undefined> = {}, map = (data: unknown) => data) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
    const qs = params.size ? `?${params}` : "";
    try {
      const res = await doFetch(`${base}/api${path}${qs}`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        redirect: "error", // a redirect could forward the Authorization header to another host
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return text(redact(`Pulso returned HTTP ${res.status} for GET /api${path}${hints[res.status] ?? ""}`), true);
      }
      return text(redact(JSON.stringify(map(await res.json()), null, 2)));
    } catch (error) {
      return text(redact(`Could not read /api${path} from ${base}: ${errorMessage(error)}`), true);
    }
  };
  const app = (appId: string) => `/apps/${encodeURIComponent(appId)}`;
  const appId = z.string().min(1).max(100).describe("App ID from pulso_list_apps");
  const days = z.number().int().min(1).max(365).optional().describe("UTC days to include, default 30");
  const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

  server.registerTool(
    "pulso_list_apps",
    {
      title: "List Pulso apps",
      description:
        "Lists the apps the token can read with their ID, name, public key and RevenueCat webhook URL. Webhook secrets are omitted.",
      annotations: readOnly,
    },
    () =>
      get("/apps", {}, (apps) =>
        (apps as Array<{ revenueCat?: { webhookUrl?: string; signingSecretConfigured?: boolean } }>).map(
          ({ revenueCat, ...rest }) => ({
            ...rest,
            revenueCat: revenueCat && {
              webhookUrl: revenueCat.webhookUrl,
              signingSecretConfigured: revenueCat.signingSecretConfigured,
            },
          }),
        ),
      ),
  );
  server.registerTool(
    "pulso_app_overview",
    {
      title: "App overview",
      description: "Users, sessions, crash-free rates and revenue summary for an app.",
      inputSchema: { appId, days },
      annotations: readOnly,
    },
    ({ appId: id, days: d }) => get(`${app(id)}/overview`, { days: d }),
  );
  server.registerTool(
    "pulso_live_events",
    {
      title: "Live events",
      description: "The latest 50 events received for an app. Use it to verify a new integration.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: id }) => get(`${app(id)}/live`),
  );
  server.registerTool(
    "pulso_list_issues",
    {
      title: "List error issues",
      description: "Grouped errors and crashes for an app, optionally filtered by status.",
      inputSchema: { appId, days, status: z.enum(["open", "regressed", "resolved", "ignored"]).optional() },
      annotations: readOnly,
    },
    ({ appId: id, days: d, status }) => get(`${app(id)}/issues`, { days: d, status }),
  );
  server.registerTool(
    "pulso_sdk_health",
    {
      title: "SDK health",
      description: "Delivery by SDK name, version and platform: accepted and rejected events, latency and available updates.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: id }) => get(`${app(id)}/sdk-health`),
  );
  server.registerTool(
    "pulso_list_flags",
    {
      title: "List feature flags",
      description: "Feature flag definitions with defaults, rules and rollouts.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: id }) => get(`${app(id)}/flags`),
  );
  return server;
}
