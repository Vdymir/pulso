import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Api, app, appId, days, id, readOnly, surveyId } from "./api.ts";
import { validatePlan } from "./plan.ts";
import { planSchema } from "./public-tools.ts";
import { json } from "./result.ts";

/** Size limits of POST /api/apps/:appId/plan-check, checked before the request. */
const MAX_CHECK_EVENTS = 200;
const MAX_CHECK_PROPS = 50;
/** The route's body limit in bytes (PLAN_CHECK_LIMIT in apps/server/src/tracking-plan.ts). */
const MAX_CHECK_BYTES = 256_000;

/** Read-only tools over the dashboard API. They need a token with the read scope. */
export function registerDataTools(server: McpServer, { call, get }: Api): void {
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
        "Lists the apps the token can read with their ID, name, public key, modules and RevenueCat webhook URL. `modules` is what the app uses (errors, analytics, performance, flags, feedback, revenue): ignore the figures of the others. Webhook secrets are omitted.",
      annotations: readOnly,
    },
    () =>
      get(
        "/apps",
        {},
        {
          map: (apps) =>
            (apps as Array<{ revenueCat?: { webhookUrl?: string; signingSecretConfigured?: boolean } }>).map(
              ({ revenueCat, ...rest }) => ({
                ...rest,
                revenueCat: revenueCat && {
                  webhookUrl: revenueCat.webhookUrl,
                  signingSecretConfigured: revenueCat.signingSecretConfigured,
                },
              }),
            ),
        },
      ),
  );
  server.registerTool(
    "pulso_app_overview",
    {
      title: "App overview",
      description:
        "Users, sessions, crash-free rates and revenue summary for an app. Figures of modules the app does not use (see `modules` in pulso_list_apps) are zero or left over from before.",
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
      description:
        "Grouped errors and crashes for an app, optionally filtered by status, worst first (at most 100). Investigate one with pulso_issue_diagnostic.",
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
}
