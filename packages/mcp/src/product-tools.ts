import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Api, app, appId, days, id, largest, readOnly } from "./api.ts";

/** Paths of 6 steps and 10 branches would return hundreds of kilobytes. */
const MAX_PATH_NODES = 150;

/** Read-only tools over usage, revenue, feedback and saved reports. */
export function registerProductTools(server: McpServer, { call, get }: Api): void {
  const event = z.string().min(1).max(120);
  // The same limits as apps/server/src/explore.ts, so a wrong definition is explained before the request.
  const where = z
    .array(
      z.object({
        property: z.string().min(1).max(120),
        op: z.enum(["eq", "neq", "contains", "gt", "lt", "exists", "not_exists"]).optional().describe("Default eq"),
        value: z
          .union([z.string().max(200), z.number(), z.boolean()])
          .optional()
          .describe("Not used by exists and not_exists"),
      }),
    )
    .max(5)
    .optional()
    .describe("Conditions on the event's properties; all must hold");

  server.registerTool(
    "pulso_portfolio",
    {
      title: "All apps at a glance",
      description:
        "Users, sessions, crash-free rates, errors and revenue of every app the token can read, with totals. The place to " +
        "start for a question about all the apps.",
      inputSchema: { days },
      annotations: readOnly,
    },
    ({ days: d }) => get("/portfolio", { days: d }),
  );
  server.registerTool(
    "pulso_top_events",
    {
      title: "Top events and screens",
      description: "The 100 most common track events and the 100 most common screens, with counts and users.",
      inputSchema: { appId, days },
      annotations: readOnly,
    },
    ({ appId: a, days: d }) => get(`${app(a)}/events`, { days: d }),
  );
  server.registerTool(
    "pulso_event_details",
    {
      title: "Event details",
      description:
        "Daily count and users of one event or screen and the names of its properties. Pass prop to also get the 20 most " +
        "common values of that property.",
      inputSchema: {
        appId,
        days,
        name: event.describe("Event or screen name from pulso_top_events"),
        prop: event.optional().describe("Property whose values to count"),
      },
      annotations: readOnly,
    },
    ({ appId: a, days: d, name, prop }) => get(`${app(a)}/events/${encodeURIComponent(name)}`, { days: d, prop }),
  );
  server.registerTool(
    "pulso_retention",
    {
      title: "Weekly retention",
      description:
        "Users by the week they were first seen, with the share (0 to 1) active in each later week. The current week is partial.",
      inputSchema: { appId, weeks: z.number().int().min(2).max(26).optional().describe("Weekly cohorts, default 8") },
      annotations: readOnly,
    },
    ({ appId: a, weeks }) => get(`${app(a)}/retention`, { weeks }),
  );
  server.registerTool(
    "pulso_funnel",
    {
      title: "Funnel",
      description:
        "Users who complete a sequence of events in order: users, conversion from the first step and from the previous one, " +
        "and median seconds between steps. Pass by to compare platforms or app versions. Nothing is saved.",
      inputSchema: {
        appId,
        steps: z
          .array(z.union([event, z.object({ event, where })]))
          .min(2)
          .max(10)
          .describe("2 to 10 event or screen names in order, or { event, where } to filter by properties"),
        days,
        windowHours: z.number().min(1).max(2160).optional().describe("Hours to complete the funnel, default 24"),
        mode: z
          .enum(["closed", "open"])
          .optional()
          .describe("closed (default) starts at step 1; open lets users enter at any step"),
        by: z.enum(["platform", "app_version"]).optional().describe("Split the funnel by this field"),
      },
      annotations: readOnly,
    },
    ({ appId: a, ...funnel }) =>
      // POST only because the definition travels in the body: the route needs the read scope and changes nothing.
      call("read", "POST", `${app(a)}/funnel${funnel.by ? "/breakdown" : ""}`, {}, funnel),
  );
  server.registerTool(
    "pulso_paths",
    {
      title: "Paths",
      description:
        "What people do right after (forward) or before (backward) an event, as a tree of nodes with sessions and share. " +
        `Reads a sample of at most 5,000 sessions. A larger tree comes with its ${MAX_PATH_NODES} most common nodes and ` +
        "omittedNodes. Nothing is saved.",
      inputSchema: {
        appId,
        event: event.describe("Event or screen the paths start or end at"),
        where,
        direction: z.enum(["forward", "backward"]).optional().describe("Default forward"),
        depth: z.number().int().min(1).max(6).optional().describe("Steps to follow, default 3"),
        branches: z.number().int().min(1).max(10).optional().describe("Next steps kept per node, default 5; the rest merge"),
        kind: z.enum(["all", "screen", "track"]).optional().describe("Which events to follow, default all"),
        days,
      },
      annotations: readOnly,
    },
    ({ appId: a, ...paths }) =>
      call("read", "POST", `${app(a)}/paths`, {}, paths, {
        map: (data) => {
          const tree = data as { nodes: { sessions: number }[] };
          // A node never has more sessions than its parent and comes after it, so every kept node keeps its parent.
          const { kept, omitted } = largest(tree.nodes, MAX_PATH_NODES, (node) => node.sessions);
          return omitted ? { ...tree, nodes: kept, omittedNodes: omitted } : tree;
        },
      }),
  );
  server.registerTool(
    "pulso_revenue",
    {
      title: "Revenue",
      description:
        "RevenueCat revenue in USD: net and gross revenue, refunds, MRR, ARR, subscriptions, trials and their conversion, " +
        "churn, ARPU, and revenue by day, product, store, country and platform. Individual purchases are left out.",
      inputSchema: { appId, days, sandbox: z.boolean().optional().describe("Include sandbox purchases, default false") },
      annotations: readOnly,
    },
    ({ appId: a, days: d, sandbox }) =>
      get(
        `${app(a)}/revenue`,
        { days: d, sandbox: sandbox ? 1 : undefined },
        {
          map: (data) => {
            const { recent: _, ...totals } = data as Record<string, unknown>;
            return totals;
          },
        },
      ),
  );
  const date = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional();
  server.registerTool(
    "pulso_ltv",
    {
      title: "Lifetime value",
      description:
        "Net revenue per user 0, 1, 7, 14, 30, 60, 90, 180 and 365 days after they were first seen, by acquisition week, month " +
        "or platform. A mark that is not `complete` only covers the earliest users of its group.",
      inputSchema: {
        appId,
        group: z.enum(["week", "month", "platform"]).optional().describe("Default week"),
        cohort: id("Cohort ID from pulso_list_cohorts, to include only its members").optional(),
        from: date.describe("First-seen date to start at, YYYY-MM-DD in UTC, default 180 days before `to`"),
        to: date.describe("Last first-seen date, YYYY-MM-DD in UTC, default today"),
      },
      annotations: readOnly,
    },
    ({ appId: a, group, cohort, from, to }) => get(`${app(a)}/revenue/ltv`, { group, cohort, from, to }),
  );
  server.registerTool(
    "pulso_list_cohorts",
    {
      title: "List cohorts",
      description: "Saved cohorts with their conditions. Use an ID in pulso_ltv. Members are not listed.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: a }) => get(`${app(a)}/cohorts`),
  );
  server.registerTool(
    "pulso_list_feedback",
    {
      title: "List feedback",
      description:
        "What people wrote from the app, newest first: kind, message, status, platform and version. Email addresses are left " +
        "out (`hasEmail` says whether there is one) and so are screenshots.",
      inputSchema: {
        appId,
        status: z.enum(["new", "planned", "done", "dismissed"]).optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Items to return, default 50"),
      },
      annotations: readOnly,
    },
    ({ appId: a, status, limit = 50 }) =>
      get(
        `${app(a)}/feedback`,
        { status },
        {
          map: (items) =>
            (items as Array<{ email?: string | null }>)
              .slice(0, limit)
              .map(({ email, ...item }) => ({ ...item, hasEmail: Boolean(email) })),
        },
      ),
  );
  server.registerTool(
    "pulso_list_reports",
    {
      title: "List saved reports",
      description: "The app's shared custom reports with their widgets. Run one with pulso_report_results.",
      inputSchema: { appId },
      annotations: readOnly,
    },
    ({ appId: a }) => get(`${app(a)}/reports`),
  );
  server.registerTool(
    "pulso_report_results",
    {
      title: "Saved report results",
      description: "Runs a saved report and returns the data of each widget, by the widget ID in pulso_list_reports.",
      inputSchema: { appId, reportId: id("Report ID from pulso_list_reports") },
      annotations: readOnly,
    },
    ({ appId: a, reportId }) => get(`${app(a)}/reports/${encodeURIComponent(reportId)}/data`),
  );
}
