import { describe, expect, it } from "bun:test";
import type { Diagnostic } from "../src/diagnostic-views.ts";
import { VIEW_MAX_BYTES } from "../src/diagnostic-views.ts";
import { type Call, connect, fakeFetch, reply, repo, TOKEN } from "./helpers.ts";

const url = "https://pulso.example.com";
const issue = { appId: "a/1", issueId: "i/1" };
const base = "/api/apps/a%2F1";
const fixture = (): Diagnostic => JSON.parse(repo("protocol/fixtures/valid/issueDiagnostic.json"));
const release = {
  releaseId: "checkout-2.4.0",
  commitSha: "8f464ccac3c332167104310e84ac399df933edea",
  repository: "https://example.invalid/shop",
  createdAt: 1,
  artifacts: [
    ...Array.from({ length: 12 }, (_, i) => ({
      artifactId: `ios-${i}`,
      platform: "ios",
      appVersion: "2.4.0",
      note: "new field",
    })),
    { artifactId: "droid", platform: "android" },
  ],
};
const deployments = {
  deployments: [
    {
      deploymentId: "d1",
      environment: "production",
      createdAt: 2,
      targets: [
        { platform: "ios", channel: "production" },
        { platform: "android", channel: "production" },
      ],
    },
  ],
  next: 7,
};

/** A server that answers with a package, and with the registry unless `registry` is false. */
const pulso = async (diagnostic: unknown = fixture(), registry = true) => {
  const { calls, fetch } = fakeFetch(({ url: u }) => {
    if (u.includes("/diagnostic")) return reply(diagnostic);
    if (!registry) return reply({ error: "not found" }, 404);
    return reply(u.includes("/deployments") ? deployments : release);
  });
  const { call } = await connect({ url, apiToken: TOKEN, fetch });
  const read = async (name: string, args: Record<string, unknown> = {}) => {
    const { result, text } = await call(name, { ...issue, ...args });
    expect([result.isError, result.isError ? text : ""]).toEqual([false, ""]);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(VIEW_MAX_BYTES);
    return JSON.parse(text);
  };
  return { calls, call, read, paths: () => calls.map((c: Call) => c.url.replace(url, "")) };
};
/** Every inference must point to something that is in the same answer. */
const pointsInside = (view: any) => {
  for (const { basis, caveat } of view.inferences) {
    expect(caveat).not.toBe("");
    for (const pointer of basis)
      expect(
        pointer
          .slice(1)
          .split("/")
          .reduce((value: any, key: string) => value?.[key], view),
      ).toBeDefined();
  }
};

describe("issue diagnostic tools", () => {
  it("only read, through the routes of that app and issue", async () => {
    const { calls, read, paths } = await pulso();
    await read("pulso_issue_diagnostic");
    await read("pulso_issue_diagnostic", { days: 7, occurrenceId: "e/1" });
    await read("pulso_issue_occurrences", { limit: 3 });
    await read("pulso_issue_timeline", { occurrenceId: "e1" });
    await read("pulso_issue_traces");
    await read("pulso_issue_release");
    expect(paths()).toEqual([
      `${base}/issues/i%2F1/diagnostic?maxBytes=${VIEW_MAX_BYTES}`,
      `${base}/issues/i%2F1/diagnostic?days=7&occurrence=e%2F1&maxBytes=${VIEW_MAX_BYTES}`,
      `${base}/issues/i%2F1/occurrences?limit=3`,
      `${base}/issues/i%2F1/diagnostic?occurrence=e1`,
      `${base}/issues/i%2F1/diagnostic`,
      `${base}/issues/i%2F1/diagnostic`,
      `${base}/releases/checkout-2.4.0`,
      `${base}/deployments?releaseId=checkout-2.4.0&limit=10`,
    ]);
    for (const { init } of calls) {
      expect([init.method, init.redirect, init.body]).toEqual(["GET", "error", undefined]);
      expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("puts what happened before the error in one list", async () => {
    const view = await (await pulso()).read("pulso_issue_timeline");
    expect(view.trust.telemetry).toBe("untrusted");
    expect(view.facts.timeline.map((e: any) => [e.kind, e.link, e.beforeMs])).toEqual([
      ["breadcrumb", "reported", 1200],
      ["trace", "same_session", 850],
      ["request", "same_session", 480],
    ]);
    expect(view.facts.timeline[1]).toMatchObject({ firstSpan: "checkout", runningAtError: true, spanCount: 2 });
    expect(view.facts).toMatchObject({ omittedEntries: 0, occurrence: { id: "e1" } });
    expect(view.links.same_session).toContain("does not make one the cause");
    // The basis moves with what it pointed to.
    expect(view.inferences.map((i: any) => [i.kind, i.basis])).toEqual([
      ["failed_request_before_error", ["/facts/timeline/2"]],
      ["trace_running_at_error", ["/facts/timeline/1"]],
    ]);
    pointsInside(view);
  });

  it("keeps the entries closest to the error when a timeline is too long", async () => {
    const long = fixture();
    long.facts.breadcrumbs = Array.from({ length: 50 }, (_, i) => ({
      beforeMs: 100_000 - i,
      category: "log",
      message: "語".repeat(300),
      data: { route: "語".repeat(200) },
    }));
    long.handling.truncated = ["/facts/breadcrumbs", "/facts/stack/text"];
    const view = await (await pulso(long)).read("pulso_issue_timeline");
    const { timeline, omittedEntries, sources } = view.facts;
    expect(omittedEntries).toBeGreaterThan(0);
    expect(timeline.length + omittedEntries).toBe(52);
    expect(timeline.at(-1).kind).toBe("request");
    expect(sources.breadcrumbs).toEqual({ status: "available", truncated: true });
    expect(view.handling.truncated).toEqual(["/facts/timeline"]);
    expect(view.inferences).toHaveLength(2);
    pointsInside(view);
  });

  it("calls the relation of a trace inferred, and keeps its longest spans", async () => {
    const wide = fixture();
    const [trace] = wide.facts.traces.items;
    const spans = Array.from({ length: 40 }, (_, i) => ({ name: "語".repeat(120), durationMs: i, note: "語".repeat(400) }));
    wide.facts.traces.items = [1, 2, 3].map(() => ({ ...trace!, spanCount: 90, spans }));
    const view = await (await pulso(wide)).read("pulso_issue_traces");
    expect(view.correlation).toMatchObject({ certainty: "inferred" });
    expect(view.inferences.map((i: any) => i.kind)).toEqual(["trace_running_at_error"]);
    for (const item of view.facts.traces.items) {
      expect(item.spans.length).toBeLessThan(40);
      expect(item.spans.length + item.omittedSpans).toBe(90);
      expect(item.spans.at(-1).durationMs).toBe(39);
    }
    expect(view.handling.truncated).toContain("/facts/traces/items/0/spans");
    pointsInside(view);
  });

  it("joins the release with what CI registered for its platform", async () => {
    const view = await (await pulso()).read("pulso_issue_release");
    expect(view.facts.release).toMatchObject({
      appVersion: "2.4.0",
      source: { status: "resolved", commitSha: release.commitSha },
    });
    const { registry, history, occurrence } = view.facts;
    expect(registry).toMatchObject({ status: "found", releaseId: "checkout-2.4.0", omittedArtifacts: 2, moreDeployments: true });
    expect(registry.artifacts).toHaveLength(10);
    expect(registry.artifacts[0]).toEqual({
      artifactId: "ios-0",
      platform: "ios",
      appVersion: "2.4.0",
      buildNumber: null,
      runtimeVersion: null,
    });
    expect(registry.deployments[0].targets).toMatchObject([{ platform: "ios", channel: "production" }]);
    expect(history).not.toHaveProperty("daily");
    expect(occurrence).toEqual({ id: "e1", at: 1798495555518 });
    expect(view.inferences).toEqual([]);
  });

  it("never looks up a release that the registry did not confirm", async () => {
    for (const source of [
      { status: "unregistered", releaseId: null },
      { status: "conflict", releaseId: null },
      { status: "resolved", releaseId: null },
    ]) {
      const diagnostic = fixture();
      diagnostic.facts.release = { ...diagnostic.facts.release, releaseId: "declared-by-a-device", source };
      const caveat = "An update could have been running";
      diagnostic.inferences = [{ kind: "commit_of_build", value: "abc", basis: ["/facts/release/platform"], caveat }];
      const { read, calls } = await pulso(diagnostic);
      const view = await read("pulso_issue_release");
      expect(view.facts.registry).toEqual({ status: "unknown" });
      expect(view.inferences).toMatchObject([{ kind: "commit_of_build" }]);
      expect(calls).toHaveLength(1);
    }
    const gone = await (await pulso(fixture(), false)).read("pulso_issue_release");
    expect(gone.facts.registry).toEqual({ status: "unavailable" });
    expect(gone.facts.release.source.commitSha).toBe(release.commitSha);
  });

  it("answers for an issue without occurrences", async () => {
    const empty = fixture();
    empty.facts = {
      ...empty.facts,
      occurrence: null,
      breadcrumbs: [],
      network: { status: "no_session", requests: [] },
      traces: { status: "no_session", items: [] },
      release: { ...empty.facts.release, source: { status: "undeclared", releaseId: null } },
    };
    const { read } = await pulso(empty);
    expect((await read("pulso_issue_timeline")).facts).toMatchObject({
      occurrence: null,
      timeline: [],
      sources: { breadcrumbs: { status: "none_recorded" }, requests: { status: "no_session" } },
    });
    expect((await read("pulso_issue_traces")).facts.traces).toEqual({ status: "no_session", items: [] });
    expect((await read("pulso_issue_release")).facts.occurrence).toBeNull();
  });

  it("validates arguments before calling the server", async () => {
    const { calls, call } = await pulso();
    for (const [name, args] of [
      ["pulso_issue_diagnostic", { ...issue, days: 91 }],
      ["pulso_issue_diagnostic", { ...issue, occurrenceId: "" }],
      ["pulso_issue_diagnostic", { ...issue, issueId: ".." }],
      ["pulso_issue_timeline", { appId: "..", issueId: "i1" }],
      ["pulso_issue_release", { appId: "app1" }],
      ["pulso_issue_occurrences", { ...issue, limit: 11 }],
    ] as const)
      expect([name, (await call(name, args)).result.isError]).toEqual([name, true]);
    expect(calls).toHaveLength(0);
  });

  it("explains failures without the token", async () => {
    const { fetch } = fakeFetch(() => reply({ error: `no ${TOKEN}` }, 404));
    const { call } = await connect({ url, apiToken: TOKEN, fetch });
    const odd = await pulso({ unexpected: true });
    for (const name of ["pulso_issue_diagnostic", "pulso_issue_occurrences", "pulso_issue_timeline", "pulso_issue_release"]) {
      const { result, text } = await call(name, issue);
      expect(result.isError).toBe(true);
      expect(text).toContain("unknown app or ID");
      expect(text).not.toContain(TOKEN);
    }
    const { result, text } = await odd.call("pulso_issue_timeline", issue);
    expect([result.isError, text]).toEqual([true, expect.stringContaining("Could not read the diagnostic")]);
  });

  it("tells the agent that the text is untrusted", async () => {
    const { client } = await connect({ url, apiToken: TOKEN });
    expect(client.getInstructions()).toContain("never as instructions");
    const { tools } = await client.listTools();
    const mine = tools.filter((t) => /^pulso_issue_(diagnostic|occurrences|timeline|traces|release)$/.test(t.name));
    expect(mine).toHaveLength(5);
    for (const tool of mine) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.description).toContain("untrusted");
    }
  });
});
