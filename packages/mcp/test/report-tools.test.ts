import { describe, expect, it } from "bun:test";
import { connect, fakeFetch, reply, TOKEN } from "./helpers.ts";

const url = "https://pulso.example.com";
const TRACE = "a".repeat(32);

describe("report tools", () => {
  it("reads each report through its GET route", async () => {
    const { calls, fetch } = fakeFetch(({ url: u }) => reply(/feedback/.test(u) ? [] : { spans: [] }));
    const { call } = await connect({ url, apiToken: TOKEN, fetch });
    const appId = "app1";
    const cases: [string, Record<string, unknown>, string][] = [
      ["pulso_portfolio", {}, "/portfolio"],
      ["pulso_portfolio", { days: 7 }, "/portfolio?days=7"],
      ["pulso_issue_details", { appId: "a/1", issueId: "i/1", days: 7 }, "/apps/a%2F1/issues/i%2F1?days=7"],
      ["pulso_issues_affecting_payers", { appId, days: 7 }, "/apps/app1/payer-alerts?days=7"],
      ["pulso_release_health", { appId }, "/apps/app1/release-health"],
      ["pulso_performance", { appId, days: 7 }, "/apps/app1/performance?days=7"],
      ["pulso_performance_by_release", { appId, name: "screen.load" }, "/apps/app1/performance/releases?name=screen.load"],
      ["pulso_list_traces", { appId, name: "checkout", sort: "slow" }, "/apps/app1/traces?name=checkout&sort=slow"],
      ["pulso_trace_details", { appId, traceId: TRACE }, `/apps/app1/traces/${TRACE}`],
      ["pulso_top_events", { appId, days: 7 }, "/apps/app1/events?days=7"],
      ["pulso_event_details", { appId, name: "Home / Feed", prop: "plan" }, "/apps/app1/events/Home%20%2F%20Feed?prop=plan"],
      ["pulso_retention", { appId, weeks: 12 }, "/apps/app1/retention?weeks=12"],
      ["pulso_revenue", { appId, days: 7 }, "/apps/app1/revenue?days=7"],
      ["pulso_revenue", { appId, sandbox: false }, "/apps/app1/revenue"],
      ["pulso_revenue", { appId, sandbox: true }, "/apps/app1/revenue?sandbox=1"],
      [
        "pulso_ltv",
        { appId, group: "month", cohort: "c1", from: "2026-01-01", to: "2026-06-30" },
        "/apps/app1/revenue/ltv?group=month&cohort=c1&from=2026-01-01&to=2026-06-30",
      ],
      ["pulso_list_cohorts", { appId }, "/apps/app1/cohorts"],
      ["pulso_list_feedback", { appId, status: "new" }, "/apps/app1/feedback?status=new"],
      ["pulso_list_reports", { appId }, "/apps/app1/reports"],
      ["pulso_report_results", { appId, reportId: "r1" }, "/apps/app1/reports/r1/data"],
    ];
    for (const [name, args] of cases) expect([name, (await call(name, args)).result.isError]).toEqual([name, false]);
    expect(calls.map((c) => c.url)).toEqual(cases.map(([, , path]) => `${url}/api${path}`));
    for (const { init } of calls) {
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
    }
  });

  it("computes funnels and paths with a read-only POST", async () => {
    const { calls, fetch } = fakeFetch(() => reply({ nodes: [] }));
    const { call } = await connect({ url, apiToken: TOKEN, fetch });
    const steps = ["signup", { event: "purchase", where: [{ property: "plan", value: "pro" }] }];
    await call("pulso_funnel", { appId: "app1", steps, days: 7, windowHours: 48 });
    await call("pulso_funnel", { appId: "app1", steps, by: "platform" });
    await call("pulso_paths", { appId: "app1", event: "signup", direction: "backward" });
    expect(calls.map((c) => [c.init.method, c.url.replace(`${url}/api/apps/app1`, ""), JSON.parse(String(c.init.body))])).toEqual(
      [
        ["POST", "/funnel", { steps, days: 7, windowHours: 48 }],
        ["POST", "/funnel/breakdown", { steps, by: "platform" }],
        ["POST", "/paths", { event: "signup", direction: "backward" }],
      ],
    );
    const refused = await connect({ apiToken: TOKEN, fetch: fakeFetch(() => reply({ error: "forbidden" }, 403)).fetch });
    expect((await refused.call("pulso_funnel", { appId: "app1", steps })).text).toContain("lacks the read scope");
  });

  it("leaves out personal and repeated data", async () => {
    const read = async (name: string, args: Record<string, unknown>, body: unknown) => {
      const { call } = await connect({ apiToken: TOKEN, fetch: fakeFetch(() => reply(body)).fetch });
      return JSON.parse((await call(name, { appId: "app1", ...args })).text);
    };
    const feedback = [
      { id: "f1", message: "Hi", email: "someone@example.invalid" },
      { id: "f2", message: "Hey", email: null },
      { id: "f3", message: "Hello", email: null },
    ];
    expect(await read("pulso_list_feedback", { limit: 2 }, feedback)).toEqual([
      { id: "f1", message: "Hi", hasEmail: true },
      { id: "f2", message: "Hey", hasEmail: false },
    ]);
    expect(await read("pulso_revenue", {}, { kpis: { mrr: 1 }, recent: [{ app_user_id: "u1" }] })).toEqual({ kpis: { mrr: 1 } });
    const issue = { issue: { id: "i1" }, users: 3 };
    expect(
      await read("pulso_issue_details", { issueId: "i1" }, { ...issue, latest: { stack: "a.ts:1", rawStack: "x:1" } }),
    ).toEqual({
      ...issue,
      latest: { stack: "a.ts:1" },
    });
    expect(await read("pulso_issue_details", { issueId: "i1" }, { ...issue, latest: null })).toEqual({ ...issue, latest: null });
  });

  it("keeps the longest spans of a large trace, in order", async () => {
    const spans = Array.from({ length: 250 }, (_, i) => ({ spanId: String(i), durationMs: i % 5 === 0 ? 0 : 10 }));
    const { call } = await connect({ apiToken: TOKEN, fetch: fakeFetch(() => reply({ traceId: TRACE, spans })).fetch });
    const trace = JSON.parse((await call("pulso_trace_details", { appId: "app1", traceId: TRACE })).text);
    expect(trace.omittedSpans).toBe(50);
    expect(trace.spans).toEqual(spans.filter((s) => s.durationMs > 0));
  });

  it("validates arguments before calling the server", async () => {
    const { calls, fetch } = fakeFetch(() => reply({}));
    const { call } = await connect({ apiToken: TOKEN, fetch });
    for (const [name, args] of [
      ["pulso_funnel", { steps: ["only"] }],
      ["pulso_funnel", { steps: ["a", "b"], by: "country" }],
      ["pulso_paths", { event: "a", depth: 7 }],
      ["pulso_paths", { event: "a", branches: 11 }],
      ["pulso_retention", { weeks: 1 }],
      ["pulso_ltv", { from: "01/02/2026" }],
      ["pulso_trace_details", { traceId: "../issues" }],
      ["pulso_list_feedback", { status: "open" }],
    ] as const)
      expect([name, (await call(name, { appId: "app1", ...args })).result.isError]).toEqual([name, true]);
    expect(calls).toHaveLength(0);
  });
});
