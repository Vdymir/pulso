import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Api, app, appId, days, id, largest, readOnly } from "./api.ts";

/** The first look at a native crash runs the platform's symbolication tools, which the server lets take 20 seconds each. */
const SYMBOLICATION_TIMEOUT_MS = 50_000;
/** A trace has up to 1,000 spans. */
const MAX_SPANS = 200;

/** Read-only tools over errors, releases and performance. */
export function registerQualityTools(server: McpServer, { get }: Api): void {
  server.registerTool(
    "pulso_issue_details",
    {
      title: "Error issue details",
      description:
        "One issue with its latest occurrence: readable stack (source maps, R8 mappings and native symbols applied when " +
        "uploaded), breadcrumbs, tags and device, plus daily counts, releases, platforms and how many users and paying users " +
        "it reached. Use it to investigate an error from pulso_list_issues.",
      inputSchema: { appId, issueId: id("Issue ID from pulso_list_issues"), days },
      annotations: readOnly,
    },
    ({ appId: a, issueId, days: d }) =>
      get(
        `${app(a)}/issues/${encodeURIComponent(issueId)}`,
        { days: d },
        {
          timeoutMs: SYMBOLICATION_TIMEOUT_MS,
          // rawStack repeats `stack` or is its unreadable version.
          map: (detail) => {
            const { latest, ...rest } = detail as { latest?: Record<string, unknown> | null };
            const { rawStack: _, ...occurrence } = latest ?? {};
            return { ...rest, latest: latest ? occurrence : null };
          },
        },
      ),
  );
  server.registerTool(
    "pulso_issues_affecting_payers",
    {
      title: "Issues that reach paying users",
      description:
        "The 5 open or regressed issues that reached most active subscribers and buyers in the period. Use it to decide what " +
        "to fix first. Needs RevenueCat data and identified users.",
      inputSchema: { appId, days },
      annotations: readOnly,
    },
    ({ appId: a, days: d }) => get(`${app(a)}/payer-alerts`, { days: d }),
  );
  server.registerTool(
    "pulso_release_health",
    {
      title: "Release health",
      description:
        "Each release by platform: adoption, crash-free sessions and users (0 to 1), errors, new issues, and a verdict " +
        "against the previous release (improved, regressed and so on). Use it to check how a version is doing.",
      inputSchema: { appId, days },
      annotations: readOnly,
    },
    ({ appId: a, days: d }) => get(`${app(a)}/release-health`, { days: d }),
  );
  server.registerTool(
    "pulso_performance",
    {
      title: "Performance",
      description:
        "Percentiles (p50, p75, p95) of app start, screen load, HTTP requests and custom metrics, with the slowest endpoints " +
        "and their error rate, screens, start types and the daily p75.",
      inputSchema: { appId, days },
      annotations: readOnly,
    },
    ({ appId: a, days: d }) => get(`${app(a)}/performance`, { days: d }),
  );
  server.registerTool(
    "pulso_performance_by_release",
    {
      title: "Performance by release",
      description:
        "One metric compared across releases and over-the-air updates of each platform, with a verdict against the previous one.",
      inputSchema: {
        appId,
        days,
        name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe("Metric name from pulso_performance, such as app.start (default) or screen.load"),
      },
      annotations: readOnly,
    },
    ({ appId: a, days: d, name }) => get(`${app(a)}/performance/releases`, { days: d, name }),
  );
  server.registerTool(
    "pulso_list_traces",
    {
      title: "List traces",
      description: "Up to 50 traces with duration, spans and errors, the most recent or the slowest first.",
      inputSchema: {
        appId,
        days,
        name: z.string().trim().min(1).max(120).optional().describe("Only traces whose root span has this name"),
        sort: z.enum(["recent", "slow"]).optional().describe("Default recent"),
      },
      annotations: readOnly,
    },
    ({ appId: a, days: d, name, sort }) => get(`${app(a)}/traces`, { days: d, name, sort }),
  );
  server.registerTool(
    "pulso_trace_details",
    {
      title: "Trace details",
      description:
        "The spans of one trace with offset, duration, status and attributes, to see where the time goes. A trace of more than " +
        `${MAX_SPANS} spans comes with the longest ones and omittedSpans. With \`joined\`, pulso_backend_trace also has what the ` +
        "backends did.",
      inputSchema: {
        appId,
        traceId: z
          .string()
          .regex(/^[0-9a-f]{32}$/)
          .describe("traceId from pulso_list_traces"),
      },
      annotations: readOnly,
    },
    ({ appId: a, traceId }) =>
      get(
        `${app(a)}/traces/${traceId}`,
        {},
        {
          map: (data) => {
            const trace = data as { spans: { durationMs: number }[] };
            const { kept, omitted } = largest(trace.spans, MAX_SPANS, (span) => span.durationMs);
            return omitted ? { ...trace, spans: kept, omittedSpans: omitted } : trace;
          },
        },
      ),
  );
}
