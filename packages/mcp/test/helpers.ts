import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createServer, type ServerOptions } from "../src/server.ts";

export const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
export const TOKEN = "pat_test-read-token-123";
export const ADMIN = "admin-secret-token-123";
export const PUBLIC_TOOLS = [
  "pulso_generate_typed_events",
  "pulso_integration_guide",
  "pulso_send_test_event",
  "pulso_validate_tracking_plan",
];
export const DATA_TOOLS = [
  "pulso_app_overview",
  "pulso_attribution",
  "pulso_backend_logs",
  "pulso_backend_operations",
  "pulso_backend_telemetry",
  "pulso_backend_trace",
  "pulso_backend_traces",
  "pulso_campaign_conversion",
  "pulso_check_tracking_plan",
  "pulso_event_details",
  "pulso_experiment_results",
  "pulso_fix_verification",
  "pulso_funnel",
  "pulso_incident_impact",
  "pulso_issue_details",
  "pulso_issue_diagnostic",
  "pulso_issue_fixes",
  "pulso_issue_occurrences",
  "pulso_issue_release",
  "pulso_issue_service_incidents",
  "pulso_issue_timeline",
  "pulso_issue_traces",
  "pulso_issues_affecting_payers",
  "pulso_list_apps",
  "pulso_list_cohorts",
  "pulso_list_experiments",
  "pulso_list_feedback",
  "pulso_list_flags",
  "pulso_list_issues",
  "pulso_list_maintenance",
  "pulso_list_reports",
  "pulso_list_service_incidents",
  "pulso_list_services",
  "pulso_list_surveys",
  "pulso_list_traces",
  "pulso_live_events",
  "pulso_ltv",
  "pulso_monitor_details",
  "pulso_monitor_history",
  "pulso_paths",
  "pulso_performance",
  "pulso_performance_by_release",
  "pulso_portfolio",
  "pulso_release_health",
  "pulso_report_results",
  "pulso_retention",
  "pulso_revenue",
  "pulso_sdk_health",
  "pulso_service_incident",
  "pulso_survey_results",
  "pulso_survey_text_answers",
  "pulso_top_events",
  "pulso_trace_details",
];
export const WRITE_TOOLS = [
  "pulso_create_draft_survey",
  "pulso_declare_fix_release",
  "pulso_link_issue_fix",
  "pulso_stop_survey",
];

export type Call = { url: string; init: RequestInit };
export function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}
export const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function connect(options: ServerOptions = {}) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(options).connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const texts = result.content.map((c) => (c.type === "text" ? c.text : ""));
    return { result, texts, text: texts.join("\n") };
  };
  return { client, call };
}
