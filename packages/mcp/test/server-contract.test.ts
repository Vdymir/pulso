import { afterAll, beforeAll, describe, expect, it, setSystemTime } from "bun:test";
import { connect, DATA_TOOLS } from "./helpers.ts";
import { createApp } from "../../../apps/server/src/app.ts";
import { type DB, openDb } from "../../../apps/server/src/db.ts";
import { seedDemo } from "../../../apps/server/src/seed.ts";
import { request as otlpRequest, span as otlpSpan, START as OTLP_START } from "../../../apps/server/test/helpers/otlp.ts";
import { logs as otlpLogs } from "../../../apps/server/test/helpers/otlp-logs.ts";
import { nowMillis } from "../../../apps/server/src/util.ts";

// The MCP server is published on its own and repeats routes and limits of this API. Running every data tool against
// the real server, with a token that can only read, shows when they drift apart.
const ADMIN = "adm_test";
const OTLP_TRACE = "5b8aa5a2d2c872e8321cf37308d69df2";
const TRACE = "0af7651916cd43dd8448eb211c80319c";
/** Most characters a tool may return for the demo's 30 days, about 6,000 tokens. */
const MAX_OUTPUT = 24_000;

let db: DB;
let app: ReturnType<typeof createApp>;
let mcp: Awaited<ReturnType<typeof connect>>;
let appId: string;

const admin = async (path: string, body: unknown, method = "POST") => {
  const headers = { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" };
  const res = await app.request(path, { method, headers, body: JSON.stringify(body) });
  expect(res.status).toBeLessThan(300);
  return (await res.json()) as any;
};
const read = async (name: string, args: Record<string, unknown> = {}) => {
  const { result, text } = await mcp.call(name, args);
  expect([name, result.isError, result.isError ? text : ""]).toEqual([name, false, ""]);
  expect([name, text.length < MAX_OUTPUT]).toEqual([name, true]);
  return JSON.parse(text);
};

beforeAll(async () => {
  // The demo ends now: on a Thursday or Friday, its current retention week can still be empty.
  setSystemTime(Date.UTC(2026, 11, 28, 12));
  db = openDb(":memory:");
  const demo = seedDemo(db, { scale: 0.1 })[0]!;
  appId = demo.appId!;
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const span = { id: "span-1", kind: "perf", unit: "ms", name: "checkout", value: 300, ts: nowMillis() - 1000 };
  const events = [{ ...span, traceId: TRACE, spanId: "b7ad6b7169203331", ctx: { platform: "ios", appVersion: "3.2.1" } }];
  const ingested = await app.request(`/v1/ingest?key=${demo.publicKey}`, { method: "POST", body: JSON.stringify({ events }) });
  expect(await ingested.json()).toMatchObject({ accepted: 1 });
  db.prepare("UPDATE feedback SET email = 'someone@example.invalid' WHERE app_id = ?").run(appId);
  const { secret } = await admin("/api/access/tokens", { name: "mcp", scopes: ["read"] });
  mcp = await connect({
    url: "https://pulso.example.com",
    apiToken: secret,
    fetch: ((url: string, init: RequestInit) => app.request(url, init)) as unknown as typeof fetch,
  });
}, 30_000);
afterAll(() => {
  setSystemTime();
  db.close();
});

describe("MCP data tools against the server", () => {
  it("answers every tool with a read-only token", async () => {
    const definition = {
      range: { type: "relative", days: 30 },
      widgets: [{ id: "users", type: "kpi", metric: "active_users" }],
    };
    const report = await admin(`/api/apps/${appId}/reports`, { name: "Weekly", visibility: "shared", definition });
    const conditions = [{ type: "trait", key: "plan", op: "eq", value: "pro" }];
    const cohort = await admin(`/api/apps/${appId}/cohorts`, {
      name: "Pro",
      definition: { match: "all", activeDays: 30, conditions },
    });

    const called = new Set<string>();
    const run = (name: string, args: Record<string, unknown> = {}) => {
      called.add(name);
      return read(name, name === "pulso_list_apps" || name === "pulso_portfolio" ? args : { appId, ...args });
    };

    expect((await run("pulso_list_apps")).length).toBe(3);
    expect((await run("pulso_portfolio")).apps.length).toBe(3);
    expect((await run("pulso_app_overview")).kpis).toBeDefined();
    expect((await run("pulso_live_events")).length).toBe(50);
    for (const name of ["pulso_sdk_health", "pulso_list_flags", "pulso_attribution", "pulso_campaign_conversion"])
      await run(name);
    await run("pulso_check_tracking_plan", { plan: { workout_completed: {} } });

    const [issue] = await run("pulso_list_issues");
    const detail = await run("pulso_issue_details", { issueId: issue.id });
    expect(detail.issue.id).toBe(issue.id);
    expect(detail.latest.stack).toContain("at ");
    expect(detail.latest).not.toHaveProperty("rawStack");
    const { facts } = await run("pulso_issue_occurrences", { issueId: issue.id });
    const [{ id: occurrenceId }] = facts.occurrences;
    for (const name of ["pulso_issue_diagnostic", "pulso_issue_timeline", "pulso_issue_traces", "pulso_issue_release"])
      expect((await run(name, { issueId: issue.id, occurrenceId })).facts.occurrence.id).toBe(occurrenceId);
    expect(await run("pulso_issue_fixes", { issueId: issue.id })).toEqual({ issueId: issue.id, fixes: [] });
    await admin(`/api/apps/${appId}/issues/${issue.id}/fixes/pr-1`, { fixCommit: "b".repeat(40) }, "PATCH");
    const verification = await run("pulso_fix_verification", { issueId: issue.id, fixId: "pr-1" });
    expect(verification.platforms[0]).toMatchObject({ state: "not_observed", reasons: ["no_deployment"] });
    await run("pulso_issues_affecting_payers");
    expect((await run("pulso_release_health")).platforms.length).toBeGreaterThan(0);

    const { metrics } = await run("pulso_performance");
    expect((await run("pulso_performance_by_release", { name: metrics[0].name })).metric).toBe(metrics[0].name);
    expect((await run("pulso_list_traces", { name: "checkout", sort: "slow" })).traces[0].traceId).toBe(TRACE);
    expect((await run("pulso_trace_details", { traceId: TRACE })).spans).toHaveLength(1);

    const { track } = await run("pulso_top_events");
    const names = track.slice(0, 3).map((e: { name: string }) => e.name);
    const event = await run("pulso_event_details", { name: "workout_completed", prop: "type" });
    expect(event.name).toBe("workout_completed");
    expect((await run("pulso_retention", { weeks: 4 })).length).toBe(4);
    const filtered = { event: names[1], where: [{ property: "missing", op: "not_exists" }] };
    expect(await run("pulso_funnel", { steps: [names[0], filtered], days: 7, windowHours: 2160, mode: "open" })).toHaveLength(2);
    expect((await run("pulso_funnel", { steps: names, by: "app_version" })).segments.length).toBeGreaterThan(0);
    // The largest tree the tool allows comes trimmed, and still hangs together.
    const { nodes, omittedNodes } = await run("pulso_paths", { event: names[0], depth: 6, branches: 10 });
    expect(omittedNodes).toBeGreaterThan(0);
    const ids = new Set(nodes.map((n: { id: number }) => n.id));
    expect(nodes.filter((n: { parent: number | null }) => n.parent !== null && !ids.has(n.parent))).toEqual([]);

    const revenue = await run("pulso_revenue", { sandbox: true });
    expect(revenue.kpis.mrr).toBeGreaterThan(0);
    expect(revenue).not.toHaveProperty("recent");
    expect((await run("pulso_ltv", { group: "month", from: "2026-01-01" })).group).toBe("month");
    expect((await run("pulso_list_cohorts"))[0].id).toBe(cohort.id);
    await run("pulso_ltv", { cohort: cohort.id });

    const [feedback] = await run("pulso_list_feedback", { limit: 200 });
    expect(feedback).toMatchObject({ hasEmail: true });
    expect(JSON.stringify(feedback)).not.toContain("someone@example.invalid");
    expect((await run("pulso_list_reports")).reports[0].id).toBe(report.id);
    expect((await run("pulso_report_results", { reportId: report.id })).widgets).toHaveLength(1);

    const { surveys } = await run("pulso_list_surveys");
    const survey = surveys.find((s: any) => s.questions.some((q: any) => q.type === "text"));
    await run("pulso_survey_results", { surveyId: survey.id });
    const { id: questionId } = survey.questions.find((q: any) => q.type === "text");
    await run("pulso_survey_text_answers", { surveyId: survey.id, questionId });
    const { experiments } = await run("pulso_list_experiments");
    await run("pulso_experiment_results", { experimentId: experiments[0].id });

    const service = await admin(`/api/apps/${appId}/services`, { name: "checkout-api", environment: "production" });
    const url = `https://api.example.invalid/${"a".repeat(470)}`;
    // The longest URLs that a monitor may have.
    for (let i = 0; i < 20; i++) await admin(`/api/apps/${appId}/services/${service.id}/monitors`, { name: `m${i}`, url });
    const { services } = await run("pulso_list_services", { environment: "production" });
    expect(services[0].monitors[0]).toMatchObject({ url, state: "unknown", unknownReason: "never_checked" });
    expect((await run("pulso_list_services", { environment: "staging" })).services).toEqual([]);
    const details = await run("pulso_monitor_details", { monitorId: services[0].monitors[0].id });
    expect(details).toMatchObject({ service: { name: "checkout-api" }, monitor: { intervalSeconds: 60 }, results: [] });
    const monitorId = services[0].monitors[0].id;
    // The largest history: trouble every day, and more changes than fit.
    const noon = Date.UTC(2026, 11, 28, 12);
    db.prepare("UPDATE monitor_watch SET since = 0 WHERE monitor_id = ?").run(monitorId);
    for (let i = 0; i < 365; i++) {
      const start = Date.UTC(2026, 11, 28 - i);
      const reasons = JSON.stringify({ status: 100, timeout: 100, connection: 100, tls: 100, no_network: 100, internal: 100 });
      db.prepare("INSERT INTO monitor_history VALUES (?, 24, ?, 1, 1000, 1000, 1000, 100, ?, NULL)").run(
        monitorId,
        start,
        reasons,
      );
      db.prepare("INSERT INTO monitor_changes (monitor_id, at, kind) VALUES (?, ?, 'paused')").run(monitorId, noon - i);
    }
    const history = await run("pulso_monitor_history", { monitorId, days: 365 });
    expect(history).toMatchObject({ days: 365, target: 1, buckets: 365, omittedEventfulBuckets: 325, omittedChanges: 345 });
    expect(history.eventfulBuckets.at(-1).start).toBe("2026-12-28T00:00:00.000Z");
    expect(history.totals).toMatchObject({ availability: null, availabilityMissing: "low_coverage", checks: { ok: 36_500 } });

    // As many incidents, notes and windows as an app may have at once.
    const at = Date.UTC(2026, 11, 28, 11);
    for (let i = 0; i < 40; i++)
      db.prepare(
        `INSERT INTO service_incidents (id, app_id, monitor_id, service_id, service, environment, monitor, target, started_at,
           started_exact, detected_at, last_failure_at, failures, reasons, in_maintenance, ended_at, end_reason)
         VALUES (?, ?, ?, ?, ?, 'production', ?, 1, ?, 1, ?, ?, 9, '{"status":5,"timeout":4}', 0, ?, ?)`,
      ).run(
        ...[`inc-${i}`, appId, i ? null : monitorId, service.id, "s".repeat(80), "m".repeat(80), at - i, at - i, at],
        ...(i ? [at, "recovered"] : [null, null]),
      );
    const note = (text: string) => admin(`/api/apps/${appId}/service-incidents/inc-0/notes`, { text });
    for (let i = 0; i < 20; i++) await note("n".repeat(500));
    for (let i = 0; i < 60; i++)
      await admin(`/api/apps/${appId}/maintenance`, { serviceId: service.id, endsAt: at + 7_200_000, note: "w".repeat(200) });
    const list = await run("pulso_list_service_incidents", { limit: 25 });
    expect(list).toMatchObject({ open: 1, omitted: 1, next: null });
    expect(list.incidents).toHaveLength(25);
    expect(list.incidents[0]).toMatchObject({ id: "inc-0", endedAt: null, acknowledged: false });
    expect((await run("pulso_list_service_incidents", { state: "open", monitorId })).incidents).toHaveLength(1);
    const incident = await run("pulso_service_incident", { incidentId: "inc-0" });
    expect(incident).toMatchObject({ incident: { reasons: { status: 5 } }, notices: [] });
    expect(incident.timeline).toHaveLength(20);
    expect((await run("pulso_list_service_incidents", { from: at + 1, to: at + 2 })).incidents).toHaveLength(1);
    const impact = await run("pulso_incident_impact", { incidentId: "inc-1" });
    expect(impact).toMatchObject({
      incident: { id: "inc-1" },
      join: { source: "monitors" },
      evidence: { level: "not_measured" },
    });
    expect(impact.days.used + Object.values<number>(impact.days.leftOut).reduce((sum, n) => sum + n, 0)).toBe(28);
    const { id: issueId } = (await run("pulso_list_issues"))[0];
    expect(await run("pulso_issue_service_incidents", { issueId })).toMatchObject({ days: 30, incidents: expect.any(Array) });
    const maintenance = await run("pulso_list_maintenance");
    expect([maintenance.total, maintenance.windows.length]).toEqual([60, 40]);
    const [busy] = (await run("pulso_list_services")).services[0].monitors.filter((m: any) => m.id === monitorId);
    expect(busy).toMatchObject({ incidentId: "inc-0", maintenanceUntil: at + 7_200_000 });

    // What a backend sends, as it sends it.
    const { secret } = await admin(`/api/apps/${appId}/backend-credentials`, {
      name: "Backend",
      environment: "production",
      signals: ["traces", "logs"],
    });
    const spans = await app.request("/v1/traces", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-protobuf" },
      body: otlpRequest([
        otlpSpan({ name: "GET /orders/:id", ms: 40, error: true, trace: OTLP_TRACE }),
      ]) as Uint8Array<ArrayBuffer>,
    });
    expect(spans.status).toBe(200);
    const window = { from: OTLP_START - 1, to: OTLP_START + 1 };
    expect((await run("pulso_backend_operations", window)).operations).toMatchObject([
      { operation: "GET /orders/:id", received: 1, errors: 1, estimated: null, sampling: "unknown", p50: 40 },
    ]);
    const found = await run("pulso_backend_traces", { ...window, onlyErrors: true });
    expect(found.traces).toMatchObject([{ traceId: OTLP_TRACE, service: "shop", error: true }]);
    expect(await run("pulso_backend_trace", { traceId: OTLP_TRACE })).toMatchObject({
      app: null,
      unlinked: { reasons: ["no_parent"], spans: [{ status: "error" }] },
    });
    const logs = await app.request("/v1/logs", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-protobuf" },
      body: otlpLogs([{ trace: OTLP_TRACE }, { severity: 9 }]) as Uint8Array<ArrayBuffer>,
    });
    expect(logs.status).toBe(200);
    const message = "payment failed for order [n]";
    expect((await run("pulso_backend_logs", { traceId: OTLP_TRACE })).logs).toMatchObject([{ message, level: "error" }]);
    const similar = await run("pulso_backend_logs", { view: "messages", ...window });
    expect(similar.groups).toMatchObject([{ message, logs: 1 }]);
    expect((await run("pulso_backend_logs", { group: similar.groups[0].group, ...window })).logs).toHaveLength(1);
    expect(await run("pulso_backend_telemetry")).toMatchObject({
      credentials: 1,
      week: { accepted: 1 },
      logs: { credentials: 1, week: { accepted: 1, filtered: { info: 1 } } },
    });

    expect([...called].sort()).toEqual(DATA_TOOLS);
  }, 30_000);

  it("explains an unknown issue", async () => {
    const { result, text } = await mcp.call("pulso_issue_details", { appId, issueId: "nope" });
    expect(result.isError).toBe(true);
    expect(text).toContain("unknown app or ID");
  });
});
