import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it } from "bun:test";
import { createServer, credentialsFromEnv, resolveBaseUrl, type ServerOptions } from "../src/server.ts";

const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const TOKEN = "pat_test-read-token-123";
const ADMIN = "admin-secret-token-123";
const PUBLIC_TOOLS = [
  "pulso_generate_typed_events",
  "pulso_integration_guide",
  "pulso_send_test_event",
  "pulso_validate_tracking_plan",
];
const DATA_TOOLS = [
  "pulso_app_overview",
  "pulso_attribution",
  "pulso_campaign_conversion",
  "pulso_check_tracking_plan",
  "pulso_experiment_results",
  "pulso_list_apps",
  "pulso_list_experiments",
  "pulso_list_flags",
  "pulso_list_issues",
  "pulso_list_surveys",
  "pulso_live_events",
  "pulso_sdk_health",
  "pulso_survey_results",
  "pulso_survey_text_answers",
];
const WRITE_TOOLS = ["pulso_create_draft_survey", "pulso_stop_survey"];

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function connect(options: ServerOptions = {}) {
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

describe("configuration", () => {
  it("accepts https and localhost http only", () => {
    expect(resolveBaseUrl()).toBe("http://localhost:4318");
    expect(resolveBaseUrl("https://pulso.example.com/")).toBe("https://pulso.example.com");
    expect(resolveBaseUrl("http://127.0.0.1:4318")).toBe("http://127.0.0.1:4318");
    expect(resolveBaseUrl("http://[::1]:4318")).toBe("http://[::1]:4318");
    expect(() => resolveBaseUrl("http://pulso.example.com")).toThrow(/https/);
    expect(() => resolveBaseUrl("ftp://localhost")).toThrow(/https/);
    expect(() => resolveBaseUrl("https://user:pass@pulso.example.com")).toThrow(/credentials/);
    expect(() => resolveBaseUrl("not a url")).toThrow(/valid URL/);
    expect(() => createServer({ url: "http://10.0.0.2:4318" })).toThrow();
  });

  it("registers data tools only with a token", async () => {
    const names = async (options: ServerOptions) =>
      (await (await connect(options)).client.listTools()).tools.map((t) => t.name).sort();
    expect(await names({})).toEqual(PUBLIC_TOOLS);
    expect(await names({ apiToken: "  ", adminToken: " " })).toEqual(PUBLIC_TOOLS);
    expect(await names({ apiToken: TOKEN })).toEqual([...PUBLIC_TOOLS, ...DATA_TOOLS].sort());
    expect(await names({ adminToken: ADMIN })).toEqual([...PUBLIC_TOOLS, ...DATA_TOOLS].sort());
  });

  it("registers write tools only with an explicit opt-in and an API token", async () => {
    const names = async (options: ServerOptions) =>
      (await (await connect(options)).client.listTools()).tools.map((t) => t.name).sort();
    const read = [...PUBLIC_TOOLS, ...DATA_TOOLS].sort();
    expect(await names({ allowWrites: true })).toEqual(PUBLIC_TOOLS);
    expect(await names({ apiToken: TOKEN, allowWrites: false })).toEqual(read);
    expect(await names({ adminToken: ADMIN, allowWrites: true })).toEqual(read);
    expect(await names({ apiToken: TOKEN, allowWrites: true })).toEqual([...read, ...WRITE_TOOLS].sort());
    const { tools } = await (await connect({ apiToken: TOKEN, allowWrites: true })).client.listTools();
    for (const tool of tools) {
      const writes = WRITE_TOOLS.includes(tool.name);
      if (DATA_TOOLS.includes(tool.name)) expect(tool.annotations?.readOnlyHint).toBe(true);
      if (writes) expect(tool.annotations?.readOnlyHint).toBe(false);
      expect(tool.inputSchema.required?.includes("confirm") ?? false).toBe(writes);
    }
  });

  it("reads the write opt-in from PULSO_MCP_WRITES", () => {
    for (const value of ["1", "true", " TRUE "])
      expect(credentialsFromEnv({ PULSO_API_TOKEN: TOKEN, PULSO_MCP_WRITES: value })).toEqual({
        apiToken: TOKEN,
        allowWrites: true,
      });
    for (const value of ["0", "yes", ""])
      expect(credentialsFromEnv({ PULSO_API_TOKEN: TOKEN, PULSO_MCP_WRITES: value })).toEqual({ apiToken: TOKEN });
    const legacy = credentialsFromEnv({ PULSO_ADMIN_TOKEN: ADMIN, PULSO_MCP_WRITES: "1" });
    expect(legacy.allowWrites).toBeUndefined();
    expect(legacy.warning).toContain("PULSO_MCP_WRITES is ignored");
    expect(credentialsFromEnv({ PULSO_MCP_WRITES: "1" })).toEqual({
      warning: "PULSO_MCP_WRITES is ignored: write tools need PULSO_API_TOKEN with the write scope.",
    });
  });

  it("prefers PULSO_API_TOKEN and warns about PULSO_ADMIN_TOKEN", () => {
    expect(credentialsFromEnv({})).toEqual({});
    expect(credentialsFromEnv({ PULSO_API_TOKEN: ` ${TOKEN} ` })).toEqual({ apiToken: TOKEN });
    const legacy = credentialsFromEnv({ PULSO_ADMIN_TOKEN: ADMIN });
    expect(legacy).toMatchObject({ adminToken: ADMIN });
    expect(legacy.warning).toContain("deprecated");
    expect(legacy.warning).toContain("PULSO_API_TOKEN");
    expect(legacy.warning).toContain("read scope");
    const both = credentialsFromEnv({ PULSO_API_TOKEN: TOKEN, PULSO_ADMIN_TOKEN: ADMIN });
    expect(both).toMatchObject({ apiToken: TOKEN });
    expect(both.adminToken).toBeUndefined();
    expect(both.warning).toContain("ignored");
    for (const result of [legacy, both]) {
      expect(result.warning).not.toContain(ADMIN);
      expect(result.warning).not.toContain(TOKEN);
    }
  });
});

describe("pulso_integration_guide", () => {
  const expected: Record<string, string[]> = {
    web: ["createPulso(", "setConsent(", "captureException(", "flush()"],
    "react-native": ["appState: AppState", "nativeCrashes()", "markAppReady()"],
    expo: ["createExpoPulso(", "PulsoProvider", "nativeCrashes()", "upload-map"],
    swift: [
      "try Pulso(publicKey:",
      "await client.collectNativeCrashes()",
      "configureConsent(analytics:",
      "await client.background()",
    ],
    android: ["includeBuild(", "client.installCrashHandler()", "client.collectNativeCrashes(this)", "client.close()"],
    flutter: ["await Pulso.create(", "captureUnhandled: true", "await client.collectNativeCrashes()", "navigatorObserver"],
    kmp: ["dev.pulso.shared.Pulso(", "installCrashHandler()", "collectNativeCrashes(context)", "pulso.flush()"],
  };
  it.each(Object.entries(expected))("covers %s", async (platform, snippets) => {
    const { call } = await connect();
    const { text, result } = await call("pulso_integration_guide", { platform });
    expect(result.isError).toBeFalsy();
    for (const step of ["Install", "Initialize", "Track", "Consent", "Errors and crashes", "Flush and lifecycle"])
      expect(text).toContain(step);
    for (const snippet of snippets) expect(text).toContain(snippet);
  });

  it("rejects unknown platforms", async () => {
    const { call } = await connect();
    expect((await call("pulso_integration_guide", { platform: "cobol" })).result.isError).toBe(true);
  });
});

describe("tracking plans", () => {
  it("validates the repository plan as a string or object", async () => {
    const { call } = await connect();
    const plan = repo("protocol/events.json");
    for (const input of [plan, JSON.parse(plan)]) {
      const { text, result } = await call("pulso_validate_tracking_plan", { plan: input });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text)).toEqual({ valid: true, events: ["purchase_completed", "trial_started", "demo_tap"] });
    }
  });

  it("reports every invalid event with the protocol/events.mjs rules", async () => {
    const { call } = await connect();
    const plan = { ok: { a: "string" }, "Bad-Name": {}, bad_type: { x: "object" }, bad_prop: { 'x"': "number" }, not_object: [] };
    const { text, result } = await call("pulso_validate_tracking_plan", { plan });
    expect(result.isError).toBe(true);
    const { valid, errors } = JSON.parse(text);
    expect(valid).toBe(false);
    expect(errors).toEqual([
      "Bad-Name: Invalid identifier: Bad-Name",
      "bad_type: Invalid type for x",
      'bad_prop: Invalid identifier: x"',
      "not_object: Expected an object",
    ]);
    expect(JSON.parse((await call("pulso_validate_tracking_plan", { plan: "{oops" })).text).errors[0]).toMatch(/^Invalid JSON/);
    expect(JSON.parse((await call("pulso_validate_tracking_plan", { plan: "[]" })).text).errors).toEqual(["Expected an object"]);
  });

  it("warns about reserved events without rejecting the plan", async () => {
    const { call } = await connect();
    const plan = { campaign_open: { source: "string", landing_url: "string" }, element_clicked: { tag: "number" }, buy: {} };
    const { text, result } = await call("pulso_validate_tracking_plan", { plan });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(text);
    expect(body.valid).toBe(true);
    expect(body.events).toEqual(["campaign_open", "element_clicked", "buy"]);
    expect(body.warnings.map((w: string) => w.split(":")[0])).toEqual([
      "campaign_open",
      "campaign_open.landing_url",
      "element_clicked",
      "element_clicked.tag",
    ]);
    expect(body.warnings[3]).toContain("Declare it as string");

    const invalid = JSON.parse((await call("pulso_validate_tracking_plan", { plan: { app_opened: {}, "Bad-Name": {} } })).text);
    expect(invalid.valid).toBe(false);
    expect(invalid.warnings).toHaveLength(1);

    const { texts } = await call("pulso_generate_typed_events", { plan, language: "typescript" });
    expect(texts).toHaveLength(3);
    expect(texts[1]).toContain('client.track("campaign_open", {"source": p_source, "landing_url": p_landing_url});');
    expect(texts[2]).toStartWith("Warnings:\n- campaign_open: reserved for campaign attribution");
  });

  it("generates the same files as node protocol/events.mjs", async () => {
    const { call } = await connect();
    const plan = repo("protocol/events.json");
    const files = {
      typescript: "events.ts",
      swift: "Events.swift",
      kotlin: "Events.kt",
      kmp: "SharedEvents.kt",
      dart: "events.dart",
    };
    for (const [language, file] of Object.entries(files)) {
      const { texts } = await call("pulso_generate_typed_events", { plan, language });
      expect(texts[0]).toContain(file);
      expect(texts[1]).toBe(repo(`examples/generated/${file}`));
      expect(texts).toHaveLength(2);
    }
    expect((await call("pulso_generate_typed_events", { plan: { "1x": {} }, language: "swift" })).result.isError).toBe(true);
  });
});

describe("pulso_send_test_event", () => {
  it("posts a valid protocol v1 batch with the public key", async () => {
    const { calls, fetch } = fakeFetch(() => reply({ accepted: 1, rejected: 0 }));
    const { call } = await connect({ url: "https://pulso.example.com", fetch });
    const { text, result } = await call("pulso_send_test_event", { publicKey: "pk_abc-123", name: "checkout_test" });
    expect(result.isError).toBe(false);
    expect(JSON.parse(text)).toMatchObject({
      accepted: true,
      status: 200,
      counts: { accepted: 1, rejected: 0 },
      event: { name: "checkout_test" },
    });

    const [{ url, init }] = calls as [Call];
    expect(url).toBe("https://pulso.example.com/v1/ingest?key=pk_abc-123");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    const body = JSON.parse(String(init.body));
    const { $schema, ...schema } = JSON.parse(repo("protocol/schemas/batch.json"));
    const check = new AjvJsonSchemaValidator().getValidator(schema)(body);
    expect(check.errorMessage).toBeUndefined();
    expect(check.valid).toBe(true);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({ kind: "track", name: "checkout_test" });
  });

  it("reports rejected keys and events", async () => {
    const { call } = await connect({ fetch: fakeFetch(() => reply({ error: "invalid key" }, 401)).fetch });
    const denied = await call("pulso_send_test_event", { publicKey: "pk_wrong" });
    expect(denied.result.isError).toBe(true);
    expect(JSON.parse(denied.text)).toMatchObject({ accepted: false, status: 401, error: "invalid key" });

    const { call: call2 } = await connect({ fetch: fakeFetch(() => reply({ accepted: 0, rejected: 1 })).fetch });
    expect((await call2("pulso_send_test_event", { publicKey: "pk_ok" })).result.isError).toBe(true);
  });

  it("refuses anything that is not a public key", async () => {
    const { calls, fetch } = fakeFetch(() => reply({ accepted: 1, rejected: 0 }));
    const { call } = await connect({ fetch });
    for (const publicKey of ["sk_secret", TOKEN, "pk_"])
      expect((await call("pulso_send_test_event", { publicKey })).result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("data tools", () => {
  const apps = [
    {
      id: "app1",
      name: "Demo",
      publicKey: "pk_demo",
      createdAt: 1,
      revenueCat: {
        webhookUrl: "https://pulso.example.com/v1/integrations/revenuecat/app1",
        authorizationHeader: "rcw_secret",
        signingSecretConfigured: false,
      },
    },
  ];

  it("uses GET with the bearer token and strips webhook secrets", async () => {
    const { calls, fetch } = fakeFetch(({ url }) => reply(url.endsWith("/api/apps") ? apps : { url }));
    const { call } = await connect({ url: "https://pulso.example.com", apiToken: TOKEN, fetch });
    const listed = await call("pulso_list_apps");
    expect(listed.text).not.toContain("rcw_secret");
    expect(JSON.parse(listed.text)[0]).toMatchObject({
      id: "app1",
      publicKey: "pk_demo",
      revenueCat: { signingSecretConfigured: false },
    });

    await call("pulso_app_overview", { appId: "app1", days: 7 });
    await call("pulso_live_events", { appId: "app/1" });
    await call("pulso_list_issues", { appId: "app1", status: "open" });
    await call("pulso_sdk_health", { appId: "app1" });
    await call("pulso_list_flags", { appId: "app1" });
    expect(calls.map((c) => c.url.replace("https://pulso.example.com", ""))).toEqual([
      "/api/apps",
      "/api/apps/app1/overview?days=7",
      "/api/apps/app%2F1/live",
      "/api/apps/app1/issues?status=open",
      "/api/apps/app1/sdk-health",
      "/api/apps/app1/flags",
    ]);
    for (const { init } of calls) {
      expect(init.method ?? "GET").toBe("GET");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("reads surveys, experiments and attribution through their GET routes", async () => {
    const { calls, fetch } = fakeFetch(() => reply({ ok: true }));
    const { call } = await connect({ url: "https://pulso.example.com", apiToken: TOKEN, fetch });
    const results = [
      await call("pulso_list_surveys", { appId: "app1" }),
      await call("pulso_survey_results", { appId: "app1", surveyId: "s/1" }),
      await call("pulso_survey_text_answers", { appId: "app1", surveyId: "s1", questionId: "why" }),
      await call("pulso_survey_text_answers", {
        appId: "app1",
        surveyId: "s1",
        questionId: "why",
        cursor: "1765990000000.abc",
        limit: 50,
      }),
      await call("pulso_list_experiments", { appId: "app1" }),
      await call("pulso_experiment_results", { appId: "app1", experimentId: "e1" }),
      await call("pulso_experiment_results", { appId: "app1", experimentId: "e1", days: 14 }),
      await call("pulso_attribution", { appId: "app1" }),
      await call("pulso_attribution", {
        appId: "app1",
        days: 7,
        model: "session",
        by: "campaign",
        goal: "purchase_completed",
        windowDays: 3,
      }),
      await call("pulso_campaign_conversion", { appId: "app1", goal: "purchase_completed", windowDays: 7 }),
    ];
    for (const { result } of results) expect(result.isError).toBe(false);
    expect(calls.map((c) => c.url.replace("https://pulso.example.com", ""))).toEqual([
      "/api/apps/app1/surveys",
      "/api/apps/app1/surveys/s%2F1/results",
      "/api/apps/app1/surveys/s1/answers/why",
      "/api/apps/app1/surveys/s1/answers/why?cursor=1765990000000.abc&limit=50",
      "/api/apps/app1/experiments/saved",
      "/api/apps/app1/experiments/saved/e1/results",
      "/api/apps/app1/experiments/saved/e1/results?days=14",
      "/api/apps/app1/attribution",
      "/api/apps/app1/attribution?days=7&model=session&by=campaign&goal=purchase_completed&windowDays=3",
      "/api/apps/app1/attribution/conversion?goal=purchase_completed&windowDays=7",
    ]);
    for (const { init } of calls) {
      expect(init.method ?? "GET").toBe("GET");
      expect(init.body).toBeUndefined();
    }
  });

  it("validates read arguments before calling the server", async () => {
    const { calls, fetch } = fakeFetch(() => reply({}));
    const { call } = await connect({ apiToken: TOKEN, fetch });
    for (const [name, args] of [
      ["pulso_attribution", { appId: "app1", model: "last_click" }],
      ["pulso_attribution", { appId: "app1", by: "country" }],
      ["pulso_campaign_conversion", { appId: "app1", windowDays: 0 }],
      ["pulso_survey_text_answers", { appId: "app1", surveyId: "s1", questionId: "Why?" }],
      ["pulso_survey_text_answers", { appId: "app1", surveyId: "s1", questionId: "why", limit: 500 }],
    ] as const)
      expect((await call(name, args)).result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("never returns the token in output or errors", async () => {
    for (const [options, secret] of [
      [{ apiToken: TOKEN }, TOKEN],
      [{ adminToken: ADMIN }, ADMIN],
    ] as const) {
      const responses = [
        () => reply({ echoed: `Bearer ${secret}` }),
        () => reply({ error: "unauthorized" }, 401),
        () => {
          throw new Error(`connect failed with ${secret}`);
        },
      ];
      for (const respond of responses) {
        const { call } = await connect({ ...options, fetch: fakeFetch(respond).fetch });
        const { text } = await call("pulso_live_events", { appId: "app1" });
        expect(text).not.toContain(secret);
      }
    }
  });

  it("explains auth failures with the variable in use", async () => {
    const status = async (options: ServerOptions, code: number) => {
      const { call } = await connect({ ...options, fetch: fakeFetch(() => reply({}, code)).fetch });
      const { text, result } = await call("pulso_list_flags", { appId: "app1" });
      expect(result.isError).toBe(true);
      expect(text).toContain(`HTTP ${code}`);
      return text;
    };
    expect(await status({ apiToken: TOKEN }, 401)).toContain("PULSO_API_TOKEN");
    expect(await status({ apiToken: TOKEN, adminToken: ADMIN }, 401)).toContain("PULSO_API_TOKEN");
    expect(await status({ adminToken: ADMIN }, 401)).toContain("PULSO_ADMIN_TOKEN");
    expect(await status({ apiToken: TOKEN }, 403)).toContain("lacks the read scope");
    expect(await status({ apiToken: TOKEN }, 404)).toContain("limited to other apps");
  });

  it("checks a tracking plan with one read-only POST", async () => {
    const comparison = { summary: { plannedEvents: 1, missingEvents: 1 } };
    const { calls, fetch } = fakeFetch(() => reply(comparison));
    const { call } = await connect({ url: "https://pulso.example.com", apiToken: TOKEN, fetch });
    const plan = { purchase_completed: { product: "string", price: "number" } };
    const asObject = await call("pulso_check_tracking_plan", { appId: "app/1", plan, days: 7 });
    expect(asObject.result.isError).toBe(false);
    expect(JSON.parse(asObject.text)).toEqual(comparison);
    await call("pulso_check_tracking_plan", { appId: "app1", plan: JSON.stringify(plan) });
    expect(calls.map(({ url, init }) => [init.method, url, JSON.parse(String(init.body))])).toEqual([
      ["POST", "https://pulso.example.com/api/apps/app%2F1/plan-check", { plan, days: 7 }],
      ["POST", "https://pulso.example.com/api/apps/app1/plan-check", { plan }],
    ]);
    for (const { init } of calls) {
      expect(init.redirect).toBe("error");
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(headers.get("content-type")).toBe("application/json");
    }
    const { tools } = await (await connect({ apiToken: TOKEN })).client.listTools();
    const tool = tools.find((t) => t.name === "pulso_check_tracking_plan");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool?.inputSchema.required).toEqual(["appId", "plan"]);
  });

  it("validates the plan before checking it", async () => {
    const { calls, fetch } = fakeFetch(() => reply({}));
    const { call } = await connect({ apiToken: TOKEN, fetch });
    const many = (count: number, make: (i: number) => [string, unknown]) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => make(i)));
    const cases: [Record<string, unknown>, string][] = [
      [{ appId: "app1", plan: { "Bad-Name": {} } }, "Bad-Name"],
      [{ appId: "app1", plan: { buy: { price: "float" } } }, "buy"],
      [{ appId: "app1", plan: "{not json" }, "Invalid JSON"],
      [{ appId: "app1", plan: {} }, "List at least one event"],
      [{ appId: "app1", plan: many(201, (i) => [`e${i}`, {}]) }, "at most 200 events"],
      [{ appId: "app1", plan: { buy: many(51, (i) => [`p${i}`, "string"]) } }, "at most 50 props"],
      // Within the count limits, but long names make the body about 1.3 MB.
      [
        {
          appId: "app1",
          plan: many(200, (i) => [`e${i}`.padEnd(120, "x"), many(50, (j) => [`p${j}`.padEnd(120, "x"), "string"])]),
        },
        "over the server's 256,000-byte limit",
      ],
      [{ appId: "app1", plan: { buy: {} }, days: 91 }, ""],
      [{ appId: "app1", plan: { buy: {} }, days: 0 }, ""],
    ];
    for (const [args, message] of cases) {
      const { result, text } = await call("pulso_check_tracking_plan", args);
      expect(result.isError).toBe(true);
      expect(text).toContain(message);
    }
    expect(calls).toHaveLength(0);
    const limits = { appId: "app1", plan: { ...many(199, (i) => [`e${i}`, {}]), buy: many(50, (i) => [`p${i}`, "string"]) } };
    expect((await call("pulso_check_tracking_plan", { ...limits, days: 90 })).result.isError).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("explains plan check refusals as read failures", async () => {
    const respond = async (status: number, body: unknown = {}) => {
      const { call } = await connect({ apiToken: TOKEN, fetch: fakeFetch(() => reply(body, status)).fetch });
      const outcome = await call("pulso_check_tracking_plan", { appId: "app1", plan: { buy: {} } });
      expect(outcome.result.isError).toBe(true);
      return outcome.text;
    };
    const forbidden = await respond(403, { error: "forbidden" });
    expect(forbidden).toContain("lacks the read scope");
    expect(forbidden).not.toContain("write");
    expect(await respond(404)).toContain("limited to other apps");
    expect(await respond(413)).toContain("too large");
    expect(await respond(400, { error: "Invalid tracking plan", detail: `plan.buy: ${TOKEN}` })).toBe(
      "Pulso returned HTTP 400 for POST /api/apps/app1/plan-check: Invalid tracking plan: plan.buy: [redacted]",
    );
    const { call } = await connect({
      apiToken: TOKEN,
      fetch: fakeFetch(() => {
        throw new Error("offline");
      }).fetch,
    });
    expect((await call("pulso_check_tracking_plan", { appId: "app1", plan: { buy: {} } })).text).toStartWith(
      "Could not read /api/apps/app1/plan-check",
    );
  });

  it("sends the API token instead of the admin token when both are given", async () => {
    const { calls, fetch } = fakeFetch(() => reply([]));
    const { call } = await connect({ apiToken: TOKEN, adminToken: ADMIN, fetch });
    await call("pulso_list_apps");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
});

describe("write tools", () => {
  const survey = {
    appId: "app1",
    name: "Checkout feedback",
    questions: [
      { id: "nps", type: "nps", prompt: "How likely are you to recommend us?", required: true },
      { id: "why", type: "text", prompt: "Anything else?" },
    ],
    targeting: { event: "checkout_completed", sample: 50 },
  };
  const writer = (
    respond: (call: Call) => Response = ({ init }) => reply({ id: "s1", status: "draft" }, init.method === "POST" ? 201 : 200),
  ) => {
    const fake = fakeFetch(respond);
    return {
      ...fake,
      connected: connect({ url: "https://pulso.example.com", apiToken: TOKEN, allowWrites: true, fetch: fake.fetch }),
    };
  };

  it("creates a draft survey with one POST", async () => {
    const { calls, connected } = writer();
    const { call } = await connected;
    const { result, text } = await call("pulso_create_draft_survey", { ...survey, confirm: true });
    expect(result.isError).toBe(false);
    expect(JSON.parse(text)).toEqual({ id: "s1", status: "draft" });
    const [{ url, init }] = calls as [Call];
    expect(url).toBe("https://pulso.example.com/api/apps/app1/surveys");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("content-type")).toBe("application/json");
    const { appId: _, ...body } = survey;
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it("stops a survey with one POST and no body", async () => {
    const { calls, connected } = writer(() => reply({ id: "s/1", status: "stopped" }));
    const { call } = await connected;
    const { result } = await call("pulso_stop_survey", { appId: "app1", surveyId: "s/1", confirm: true });
    expect(result.isError).toBe(false);
    expect(calls.map((c) => [c.init.method, c.url, c.init.body])).toEqual([
      ["POST", "https://pulso.example.com/api/apps/app1/surveys/s%2F1/stop", undefined],
    ]);
  });

  it("refuses to write without confirm: true or with an invalid survey", async () => {
    const { calls, connected } = writer();
    const { call } = await connected;
    for (const confirm of [undefined, false, "true"]) {
      expect((await call("pulso_create_draft_survey", { ...survey, confirm })).result.isError).toBe(true);
      expect((await call("pulso_stop_survey", { appId: "app1", surveyId: "s1", confirm })).result.isError).toBe(true);
    }
    for (const questions of [
      [],
      [{ id: "q", type: "rating", prompt: "Rate", choices: ["a", "b"] }],
      [{ id: "q", type: "single", prompt: "Pick", choices: ["only"] }],
      [{ id: "Q 1", type: "text", prompt: "Hi" }],
    ])
      expect((await call("pulso_create_draft_survey", { ...survey, questions, confirm: true })).result.isError).toBe(true);
    expect((await call("pulso_create_draft_survey", { ...survey, status: "active", confirm: true })).result.isError).toBe(false);
    // Unknown top-level arguments such as status are dropped: the request still only carries the draft definition.
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]?.init.body)).status).toBeUndefined();
  });

  it("explains server refusals without the token", async () => {
    const respond = (status: number, body: unknown) => {
      const { connected } = writer(() => reply(body, status));
      return connected.then(({ call }) => call("pulso_stop_survey", { appId: "app1", surveyId: "s1", confirm: true }));
    };
    const forbidden = await respond(403, { error: "forbidden" });
    expect(forbidden.result.isError).toBe(true);
    expect(forbidden.text).toContain("lacks the write scope");
    const conflict = await respond(409, { error: "Only an active survey can be stopped" });
    expect(conflict.text).toBe(
      "Pulso returned HTTP 409 for POST /api/apps/app1/surveys/s1/stop: Only an active survey can be stopped",
    );
    const invalid = await respond(400, { error: "Invalid survey", detail: `questions.1.choices: ${TOKEN}` });
    expect(invalid.text).toContain("Invalid survey: questions.1.choices");
    expect(invalid.text).not.toContain(TOKEN);
  });
});

describe("resources", () => {
  it("serves repository docs", async () => {
    const { client } = await connect();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain("pulso://docs/platforms");
    const { contents } = await client.readResource({ uri: "pulso://docs/platforms" });
    expect(contents[0]).toMatchObject({ mimeType: "text/markdown", text: repo("docs/platforms.md") });
  });
});
