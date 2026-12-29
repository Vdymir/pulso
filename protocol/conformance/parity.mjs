// Exercise the built JavaScript client and compare each native transport capture to the same expectations.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createPulso, memoryStorage } from "../../packages/sdk/dist/index.js";
import { commerce, revenueCat } from "../../packages/sdk/dist/revenuecat.js";
import { contracts } from "../../apps/server/src/protocol.ts";
import { checkSurveys } from "./surveys.mjs";

async function reference() {
  const events = [];
  let sdk;
  const client = createPulso({
    publicKey: "pk_demo",
    endpoint: "https://example.invalid",
    storage: memoryStorage(),
    captureUnhandled: false,
    refreshIntervalMs: 0,
    debug: true,
    launch: { processAgeMs: 1500 },
    performance: { tracePropagationTargets: ["https://api.example.invalid"] },
    deployment: { releaseId: " checkout-2.1.0 ", deploymentId: "deploy-7", environment: "preview" },
    fetch: async (url, init) => {
      if (new URL(url).pathname === "/v1/flags") return Response.json({ flags: { test: "A" }, etag: "v1" });
      const batch = JSON.parse(init.body);
      sdk = batch.sdk;
      events.push(...batch.events);
      return Response.json({ accepted: batch.events.length, rejected: 0 });
    },
  });
  try {
    await client.ready;
    await client.identify("tester");
    client.setSuperProperties({ plan: "pro" });
    client.screen("Home?token=private", { password: "hidden" });
    client.addBreadcrumb({ category: "ui", message: "tap" });
    client.captureMessage("oops");
    client.captureNativeCrash({ type: "Crash", ts: 1700000000000 });
    client.screenDuration("Home", 42);
    client.markAppReady();
    client.markAppReady();
    const load = client.startScreenLoad("Home");
    const request = client.startRequest("get", "https://api.example.invalid/items/42?token=private", load);
    request.end(200);
    load.end();
    await client.refreshFlags();
    client.simulateFlag("test", "B");
    assert.equal(client.getAssignment("test"), undefined);
    client.simulateFlag("test");
    client.track("experiment_exposure", { experiment: "test", variant: client.getAssignment("test") });
    const stop = revenueCat({
      purchases: {
        async getAppUserID() {
          return "rc";
        },
        async getCustomerInfo() {
          return { entitlements: { active: { pro: {} } } };
        },
        addCustomerInfoUpdateListener() {},
        removeCustomerInfoUpdateListener() {},
      },
    })(client);
    await new Promise((resolve) => setImmediate(resolve));
    await commerce(client).purchase("pro", async () => 42);
    stop();
    await client.flush();
    return { sdk, events };
  } finally {
    client.close();
  }
}

function check(raw) {
  const { sdk, events } = contracts.batch.parse(raw);
  assert.equal(new Set(events.map((e) => e.id)).size, events.length);
  const one = (kind, name) => {
    const matches = events.filter((e) => e.kind === kind && (!name || e.name === name));
    assert.equal(matches.length, 1, sdk.name + " " + (name ?? kind));
    return matches[0];
  };
  one("session_start");
  assert.equal(one("identify").userId, "tester");
  assert.equal(one("screen", "Home").props.plan, "pro");
  assert.equal(one("screen", "Home").props.password, "[redacted]");
  assert.ok(!JSON.stringify(events).includes("token=private"));
  const crash = events.find((e) => e.kind === "error" && e.fatal);
  assert.equal(crash.ts, 1700000000000);
  assert.equal(crash.handled, false);
  assert.equal(crash.tags.source, "native");
  for (const key of ["anonymousId", "sessionId", "userId"]) assert.equal(crash[key], undefined);
  // The crash comes from an earlier process, whose deployment is unknown. Everything else has the current one.
  for (const { ctx, id } of events) {
    const { releaseId, deploymentId, environment } = ctx;
    const expected = id === crash.id ? [undefined, undefined, undefined] : ["checkout-2.1.0", "deploy-7", "preview"];
    assert.deepEqual([releaseId, deploymentId, environment], expected, sdk.name + " deployment context");
  }
  const error = events.find((e) => e.kind === "error" && !e.fatal);
  assert.equal(error.message, "oops");
  assert.ok(error.breadcrumbs.some((c) => c.category === "ui" && c.message === "tap"));
  assert.equal(one("perf", "screen.duration").attrs.screen, "Home");
  assert.equal(one("perf", "screen.duration").value, 42);
  const start = one("perf", "app.start");
  assert.ok(start.value >= 0);
  assert.equal(start.attrs.type, "cold");
  // Good test: a valid cold-start event can silently fall back to sdk_init despite a known process age (#221).
  assert.equal(start.attrs.source, "process", "app.start must use the supplied process age");
  assert.ok(start.attrs.beforeSdkMs >= 1500 && start.attrs.beforeSdkMs <= start.value);
  assert.match(start.traceId, /^[0-9a-f]{32}$/);
  assert.match(start.spanId, /^[0-9a-f]{16}$/);
  assert.equal(start.parentSpanId, undefined);
  const load = one("perf", "screen.load");
  assert.equal(load.attrs.screen, "Home");
  assert.equal(load.status, "ok");
  assert.equal(load.parentSpanId, undefined);
  assert.notEqual(load.traceId, start.traceId);
  const request = one("perf", "http.request");
  assert.equal(request.traceId, load.traceId);
  assert.equal(request.parentSpanId, load.spanId);
  assert.notEqual(request.spanId, load.spanId);
  assert.deepEqual(request.attrs, { method: "GET", host: "api.example.invalid", path: "/items/:id", status: 200 });
  assert.equal(request.status, "ok");
  // Which requests get the header is in fixtures/trace-propagation.json. Here, that the span says so.
  assert.equal(request.propagated, true, sdk.name + " propagated");
  assert.equal(one("track", "experiment_exposure").props.variant, "A");
  assert.equal(one("alias").externalId, "rc");
  assert.deepEqual(one("track", "subscription_status").props.entitlements, ["pro"]);
  for (const name of ["purchase_started", "purchase_completed"]) {
    assert.deepEqual(one("track", name).props, { product: "pro", plan: "pro", premium: true });
  }
  console.log(sdk.name, "passed shared SDK scenarios");
}
/** The JavaScript client's survey requests, in the `<capture>.surveys` shape the native SDK tests write. */
async function referenceSurveys() {
  const capture = { request: undefined, responses: [] };
  const survey = {
    id: "s_checkout",
    name: "Checkout",
    trigger: "checkout_completed",
    questions: [{ id: "nps", type: "nps", prompt: "How likely are you to recommend us?", required: true }],
  };
  const client = createPulso({
    publicKey: "pk_demo",
    endpoint: "https://example.invalid",
    storage: memoryStorage(),
    captureUnhandled: false,
    refreshIntervalMs: 0,
    app: { version: "2.1.0" },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (path === "/v1/surveys") {
        capture.request = JSON.parse(init.body);
        return Response.json({ surveys: [survey] });
      }
      if (path === "/v1/surveys/responses") {
        capture.responses.push(JSON.parse(init.body));
        return Response.json({ accepted: true });
      }
      return Response.json(path === "/v1/flags" ? { flags: {} } : { accepted: 0, rejected: 0 });
    },
  });
  try {
    await client.identify("tester");
    const opened = new Promise((resolve) => client.onSurvey(resolve));
    client.track("checkout_completed");
    assert.equal((await opened).id, survey.id);
    assert.equal(await client.surveyShown(survey.id), "sent");
    assert.equal(await client.dismissSurvey(survey.id), "sent");
    assert.equal(await client.completeSurvey(survey.id, { nps: 9 }), "sent");
    assert.deepEqual(await client.surveys(), []);
    return capture;
  } finally {
    client.close();
  }
}

check(await reference());
checkSurveys(await referenceSurveys(), "pulso-js");
for (const file of process.argv.slice(2)) check(JSON.parse(readFileSync(file, "utf8")));
