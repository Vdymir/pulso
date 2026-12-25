import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it } from "bun:test";
import { createServer, credentialsFromEnv, resolveBaseUrl, type ServerOptions } from "../src/server.ts";
import { ADMIN, type Call, connect, DATA_TOOLS, fakeFetch, PUBLIC_TOOLS, reply, repo, TOKEN, WRITE_TOOLS } from "./helpers.ts";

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

describe("resources", () => {
  it("serves repository docs", async () => {
    const { client } = await connect();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain("pulso://docs/platforms");
    const { contents } = await client.readResource({ uri: "pulso://docs/platforms" });
    expect(contents[0]).toMatchObject({ mimeType: "text/markdown", text: repo("docs/platforms.md") });
  });
});
