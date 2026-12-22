import { randomUUID } from "node:crypto";
import { DOCS } from "./resources.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { integrationGuide, platforms } from "./guides.ts";
import { generateHelpers, languages, validatePlan, type Language } from "./plan.ts";

export const VERSION = "0.7.0";
export const DEFAULT_URL = "http://localhost:4318";
/** Size limits of POST /api/apps/:appId/plan-check, checked before the request. */
const MAX_CHECK_EVENTS = 200;
const MAX_CHECK_PROPS = 50;
/** The route's body limit in bytes (PLAN_CHECK_LIMIT in apps/server/src/tracking-plan.ts). */
const MAX_CHECK_BYTES = 256_000;

export interface ServerOptions {
  /** Pulso server base URL. https, or http for localhost only. Defaults to http://localhost:4318. */
  url?: string;
  /** Optional API token (pat_…) with the read scope. When set, the read-only data tools are registered. */
  apiToken?: string;
  /** @deprecated Use apiToken with a read-scoped token. ADMIN_TOKEN still works but grants full access. */
  adminToken?: string;
  /**
   * Registers the write tools (create a draft survey, stop a survey). Off by default. Needs apiToken with the write
   * scope: writes are never offered with the deprecated admin token.
   */
  allowWrites?: boolean;
  /** Injected for tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export const TOKEN_ENV = "PULSO_API_TOKEN";
export const LEGACY_TOKEN_ENV = "PULSO_ADMIN_TOKEN";
export const WRITES_ENV = "PULSO_MCP_WRITES";

/**
 * Picks the credential from the environment: PULSO_API_TOKEN, or the deprecated PULSO_ADMIN_TOKEN, and whether
 * PULSO_MCP_WRITES=1 opts in to the write tools. Returns a warning for stderr when the deprecated variable is used
 * or ignored, or when writes are requested without an API token.
 */
export function credentialsFromEnv(
  env: Record<string, string | undefined>,
): Pick<ServerOptions, "apiToken" | "adminToken" | "allowWrites"> & { warning?: string } {
  const apiToken = env[TOKEN_ENV]?.trim() || undefined;
  const adminToken = env[LEGACY_TOKEN_ENV]?.trim() || undefined;
  const writes = ["1", "true"].includes(env[WRITES_ENV]?.trim().toLowerCase() ?? "");
  const warnings: string[] = [];
  let credentials: Pick<ServerOptions, "apiToken" | "adminToken"> = {};
  if (apiToken) {
    credentials = { apiToken };
    if (adminToken) warnings.push(`${LEGACY_TOKEN_ENV} is ignored because ${TOKEN_ENV} is set. Remove it.`);
  } else if (adminToken) {
    credentials = { adminToken };
    warnings.push(
      `${LEGACY_TOKEN_ENV} is deprecated and grants full access. Create an API token with only the read scope ` +
        `(dashboard → Access) and set it as ${TOKEN_ENV}.`,
    );
  }
  if (writes && !apiToken) warnings.push(`${WRITES_ENV} is ignored: write tools need ${TOKEN_ENV} with the write scope.`);
  return {
    ...credentials,
    ...(writes && apiToken ? { allowWrites: true } : {}),
    ...(warnings.length ? { warning: warnings.join(" ") } : {}),
  };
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

const text = (value: string, isError = false): CallToolResult => ({ content: [{ type: "text", text: value }], isError });
const json = (value: unknown) => text(JSON.stringify(value, null, 2));
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createServer(options: ServerOptions = {}): McpServer {
  const base = resolveBaseUrl(options.url || DEFAULT_URL);
  const apiToken = options.apiToken?.trim() || undefined;
  const token = apiToken ?? (options.adminToken?.trim() || undefined);
  const tokenEnv = apiToken ? TOKEN_ENV : LEGACY_TOKEN_ENV;
  // Writes need an API token, so the server's scope and app limits apply; the full-access admin token never writes.
  const writes = Boolean(options.allowWrites && apiToken);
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
        (token
          ? " Read-only data tools (pulso_list_apps and friends) inspect live data; pulso_check_tracking_plan compares a " +
            "plan with the events the app really sends."
          : "") +
        (writes
          ? " Write tools (pulso_create_draft_survey, pulso_stop_survey) change the app: call them only when the user " +
            "explicitly asked for that change, and pass confirm: true."
          : ""),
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

  for (const [key, [path, content, description]] of Object.entries(DOCS)) {
    const uri = `pulso://docs/${key}`;
    const mimeType = path.endsWith(".json") ? "application/json" : "text/markdown";
    server.registerResource(key, uri, { title: path, description, mimeType }, () => ({
      contents: [{ uri, mimeType, text: content }],
    }));
  }

  if (!token) return server;

  // Dashboard API. Read tools issue GET to a fixed allowlist of routes, plus one read-only POST: the tracking plan
  // check, whose plan travels in the body. Write tools exist only with an explicit opt-in (allowWrites + an API token)
  // and reach exactly two routes: create a draft survey and stop a survey.
  const hints: Record<number, string> = {
    401: ` (check ${tokenEnv}: the token is wrong, expired or revoked)`,
    404: " (unknown app or ID, or the token is limited to other apps)",
    413: " (the request body is too large)",
  };
  /** The scope a route needs, which is not the method: the plan check is a POST that only reads. */
  type Scope = "read" | "write";
  type Query = Record<string, string | number | undefined>;
  const call = async (
    scope: Scope,
    method: "GET" | "POST",
    path: string,
    query: Query = {},
    body?: unknown,
    map = (data: unknown) => data,
  ) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
    const qs = params.size ? `?${params}` : "";
    try {
      const res = await doFetch(`${base}/api${path}${qs}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error", // a redirect could forward the Authorization header to another host
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        // Validation and conflict messages (400, 409, 422) say what to fix; they never contain the token.
        const detail = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
        const reason = [detail?.error, detail?.detail].filter((x) => typeof x === "string" && x).join(": ");
        const hint = res.status === 403 ? ` (the token lacks the ${scope} scope)` : (hints[res.status] ?? "");
        return text(
          redact(`Pulso returned HTTP ${res.status} for ${method} /api${path}${hint}${reason ? `: ${reason}` : ""}`),
          true,
        );
      }
      return text(redact(JSON.stringify(map(await res.json()), null, 2)));
    } catch (error) {
      return text(redact(`Could not ${scope === "read" ? "read" : "call"} /api${path} on ${base}: ${errorMessage(error)}`), true);
    }
  };
  const get = (path: string, query: Query = {}, map?: (data: unknown) => unknown) =>
    call("read", "GET", path, query, undefined, map);
  const app = (appId: string) => `/apps/${encodeURIComponent(appId)}`;
  const appId = z.string().min(1).max(100).describe("App ID from pulso_list_apps");
  const days = z.number().int().min(1).max(365).optional().describe("UTC days to include, default 30");
  const readOnly = { readOnlyHint: true, openWorldHint: true } as const;
  const id = (what: string) => z.string().min(1).max(100).describe(what);
  const surveyId = id("Survey ID from pulso_list_surveys");
  const goal = z.string().trim().min(1).max(120).optional().describe("Conversion event name (a track event)");
  const model = z
    .enum(["first_user", "session"])
    .optional()
    .describe(
      "first_user credits a user's first campaign; session credits the campaign that opened each session. Default first_user",
    );
  const windowDays = z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("Days after the campaign in which the goal counts. Default 30 for first_user, the same session for session");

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
      description:
        "Delivery by SDK name, version and platform: accepted and rejected events, dropped reserved properties, latency and available updates.",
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
  server.registerTool(
    "pulso_list_surveys",
    {
      title: "List surveys",
      description:
        "Surveys of an app, newest first, with status (draft, active or stopped), questions, targeting and counts of shown, " +
        "dismissed and completed responses.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: a }) => get(`${app(a)}/surveys`),
  );
  server.registerTool(
    "pulso_survey_results",
    {
      title: "Survey results",
      description:
        "Outcome counts, completion rate and per-question results of one survey: rating averages and distributions, the NPS " +
        "score with promoters, passives and detractors, choice counts and the latest text answers.",
      inputSchema: { appId, surveyId },
      annotations: readOnly,
    },
    ({ appId: a, surveyId: s }) => get(`${app(a)}/surveys/${encodeURIComponent(s)}/results`),
  );
  server.registerTool(
    "pulso_survey_text_answers",
    {
      title: "Survey text answers",
      description:
        "One page of a text question's answers, newest first. Pass the nextCursor of the previous page (or of the question " +
        "in pulso_survey_results) as cursor to read older answers; it is null on the last page.",
      inputSchema: {
        appId,
        surveyId,
        questionId: z
          .string()
          .regex(/^[a-z0-9_-]{1,40}$/)
          .describe("ID of a text question"),
        cursor: z.string().min(1).max(200).optional().describe("nextCursor from the previous page"),
        limit: z.number().int().min(1).max(100).optional().describe("Answers per page, 1-100, default 20"),
      },
      annotations: readOnly,
    },
    ({ appId: a, surveyId: s, questionId, cursor, limit }) =>
      get(`${app(a)}/surveys/${encodeURIComponent(s)}/answers/${encodeURIComponent(questionId)}`, { cursor, limit }),
  );
  server.registerTool(
    "pulso_list_experiments",
    {
      title: "List saved experiments",
      description:
        "Saved experiments of an app, newest first: flag key, variants, control, conversion goal, window, status and " +
        "planned start and end.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: a }) => get(`${app(a)}/experiments/saved`),
  );
  server.registerTool(
    "pulso_experiment_results",
    {
      title: "Experiment results",
      description:
        "Results of one saved experiment: exposed and converted users per variant with conversion and difference vs. control " +
        "intervals, revenue per user, guardrails, the sample ratio mismatch check and the verdict.",
      inputSchema: {
        appId,
        experimentId: id("Experiment ID from pulso_list_experiments"),
        days: days.describe("UTC days to include when the experiment has no planned start, default 30"),
      },
      annotations: readOnly,
    },
    ({ appId: a, experimentId, days: d }) =>
      get(`${app(a)}/experiments/saved/${encodeURIComponent(experimentId)}/results`, { days: d }),
  );
  server.registerTool(
    "pulso_attribution",
    {
      title: "Campaign attribution",
      description:
        "Users or sessions by campaign source, medium, campaign, term or content, with conversion to an optional goal " +
        "event. At most 100 rows, most common first, plus the unattributed (direct) traffic.",
      inputSchema: {
        appId,
        days,
        model,
        by: z.enum(["source", "medium", "campaign", "term", "content"]).optional().describe("Field to group by, default source"),
        goal,
        windowDays,
      },
      annotations: readOnly,
    },
    ({ appId: a, days: d, model: m, by, goal: g, windowDays: w }) =>
      get(`${app(a)}/attribution`, { days: d, model: m, by, goal: g, windowDays: w }),
  );
  server.registerTool(
    "pulso_campaign_conversion",
    {
      title: "Conversion and revenue by campaign",
      description:
        "For each source, medium and campaign combination: attributed users, conversion to the goal event and production " +
        "RevenueCat revenue, plus a direct or unattributed row.",
      inputSchema: { appId, days, model, goal, windowDays },
      annotations: readOnly,
    },
    ({ appId: a, days: d, model: m, goal: g, windowDays: w }) =>
      get(`${app(a)}/attribution/conversion`, { days: d, model: m, goal: g, windowDays: w }),
  );
  server.registerTool(
    "pulso_check_tracking_plan",
    {
      title: "Check a tracking plan against live events",
      description:
        "Compares a tracking plan with the track events the app stored in the last days: planned events that never arrived " +
        "(missing), props that are missing, unplanned or of another type (drift), and stored events outside the plan " +
        "(unexpected). Reads only and stores nothing. The plan is validated like pulso_validate_tracking_plan first and " +
        `may list at most ${MAX_CHECK_EVENTS} events of ${MAX_CHECK_PROPS} props each, in at most ${MAX_CHECK_BYTES} bytes of JSON.`,
      inputSchema: {
        appId,
        plan: planSchema,
        days: z.number().int().min(1).max(90).optional().describe("UTC days to compare, today included, 1-90, default 30"),
      },
      annotations: readOnly,
    },
    ({ appId: a, plan, days: d }) => {
      const result = validatePlan(plan);
      if (!result.valid) return { ...json(result), isError: true };
      const events = Object.values(result.registry);
      const problem = !events.length
        ? "List at least one event"
        : events.length > MAX_CHECK_EVENTS
          ? `Use at most ${MAX_CHECK_EVENTS} events`
          : events.some((props) => Object.keys(props as object).length > MAX_CHECK_PROPS)
            ? `Use at most ${MAX_CHECK_PROPS} props per event`
            : undefined;
      if (problem) return { ...json({ valid: false, errors: [problem] }), isError: true };
      const body = { plan: result.registry, ...(d === undefined ? {} : { days: d }) };
      // Long names can push a plan within the count limits past the body limit, which the server answers with 413.
      const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
      if (bytes > MAX_CHECK_BYTES) {
        const error = `The request would be ${bytes.toLocaleString("en-US")} bytes, over the server's ${MAX_CHECK_BYTES.toLocaleString("en-US")}-byte limit: check fewer events or use shorter names`;
        return { ...json({ valid: false, errors: [error] }), isError: true };
      }
      // POST only because the plan travels in the body: the route needs the read scope and changes nothing.
      return call("read", "POST", `${app(a)}/plan-check`, {}, body);
    },
  );

  if (!writes) return server;

  // Write tools. The schema mirrors the server's surveySchema so mistakes are caught before the request; the server
  // still validates everything, creates surveys only as drafts and records each change in the audit log.
  const confirm = z
    .literal(true)
    .describe("Must be true. Set it only when the user explicitly asked for this change in the conversation");
  const question = z.string().regex(/^[a-z0-9_-]{1,40}$/, "use 1-40 lowercase letters, digits, _ or -");
  const prompt = z.string().trim().min(1).max(300);
  const scaleLabel = z.string().trim().min(1).max(60).optional();
  const choices = z.array(z.string().trim().min(1).max(100)).min(2).max(10);
  const required = z.boolean().optional();
  const scale = { id: question, prompt, required, lowLabel: scaleLabel, highLabel: scaleLabel };
  const questions = z
    .array(
      z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("rating"), ...scale }),
        z.strictObject({ type: z.literal("nps"), ...scale }),
        z.strictObject({ type: z.literal("single"), id: question, prompt, required, choices }),
        z.strictObject({ type: z.literal("multiple"), id: question, prompt, required, choices }),
        z.strictObject({ type: z.literal("text"), id: question, prompt, required }),
      ]),
    )
    .min(1)
    .max(10)
    .describe("1-10 questions with unique IDs. rating is 1-5, nps is 0-10, single and multiple need 2-10 unique choices");
  const targeting = z
    .strictObject({
      event: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .nullable()
        .optional()
        .describe("Event that triggers the survey, or null for any time"),
      platforms: z
        .array(z.string().trim().min(1).max(80))
        .min(1)
        .max(20)
        .nullable()
        .optional()
        .describe("Platforms, or null for all"),
      minAppVersion: z
        .string()
        .trim()
        .max(40)
        .nullable()
        .optional()
        .describe("Lowest app version, such as 2.1.0, or null for all"),
      sample: z.number().int().min(1).max(100).optional().describe("Percentage of users who receive it, default 100"),
    })
    .optional()
    .describe("Who receives the survey once it is started. Omitted fields get their defaults");
  const write = { readOnlyHint: false, idempotentHint: false, openWorldHint: true } as const;

  server.registerTool(
    "pulso_create_draft_survey",
    {
      title: "Create a draft survey",
      description:
        "Creates a survey as a draft, which no app receives until someone selects Start in the dashboard. Needs a token with " +
        "the write scope. This tool cannot start a survey.",
      inputSchema: { appId, name: z.string().trim().min(1).max(100).describe("Survey name"), questions, targeting, confirm },
      annotations: { ...write, destructiveHint: false },
    },
    ({ appId: a, name, questions: q, targeting: t }) =>
      call("write", "POST", `${app(a)}/surveys`, {}, { name, questions: q, ...(t ? { targeting: t } : {}) }),
  );
  server.registerTool(
    "pulso_stop_survey",
    {
      title: "Stop a survey",
      description:
        "Stops an active survey: apps no longer receive it, and answers already queued on devices are still accepted. It can " +
        "be started again from the dashboard. Needs a token with the write scope.",
      inputSchema: { appId, surveyId, confirm },
      annotations: { ...write, destructiveHint: true },
    },
    ({ appId: a, surveyId: s }) => call("write", "POST", `${app(a)}/surveys/${encodeURIComponent(s)}/stop`),
  );
  return server;
}
