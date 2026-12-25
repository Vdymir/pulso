import { describe, expect, it } from "bun:test";
import type { ServerOptions } from "../src/server.ts";
import { ADMIN, type Call, connect, fakeFetch, reply, TOKEN } from "./helpers.ts";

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
