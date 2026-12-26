import { nowMillis } from "../src/util.ts";
import { beforeEach, describe, expect, it } from "bun:test";
import { createPulso, memoryStorage } from "../../../packages/sdk/src/index.js";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";

const ADMIN = "adm_test";
const DAY = 86_400_000;
let app: ReturnType<typeof createApp>;

const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() } as { status: number; body: any };
};

const sdk = (publicKey: string, extra: Record<string, unknown> = {}) =>
  createPulso({
    endpoint: "http://pulso.local",
    publicKey,
    storage: memoryStorage(),
    refreshIntervalMs: 0,
    captureUnhandled: false,
    fetch: ((url: string, init: RequestInit) => app.request(url, init)) as unknown as typeof fetch,
    ...extra,
  });

const rcEvent = (appId: string, auth: string, event: Record<string, unknown>, headers: Record<string, string> = {}) =>
  app.request(`/v1/integrations/revenuecat/${appId}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json", ...headers },
    body: JSON.stringify({ api_version: "1.0", event: { environment: "PRODUCTION", store: "APP_STORE", ...event } }),
  });

let created: any;
beforeEach(async () => {
  app = createApp(openDb(":memory:"), { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  created = (await api("/api/apps", { method: "POST", body: { name: "Mi App" } })).body;
});

it("attributes conversions after exposure, deduplicates variants and scopes deletion to one app", async () => {
  const other = (await api("/api/apps", { method: "POST", body: { name: "Otra" } })).body;
  for (const app of [created, other]) {
    const c = sdk(app.publicKey, { compression: true, user: { id: "buyer" } });
    await c.ready;
    c.track("experiment_exposure", { experiment: "price", variant: "a" });
    c.track("experiment_exposure", { experiment: "price", variant: "b" });
    c.track("buy");
    c.track("buy");
    for (let i = 0; i < 10; i++) c.track("padding", { text: "x".repeat(600) });
    await c.flush();
    c.close();
  }
  const path = "/api/apps/" + created.id;
  const rows = (await api(path + "/experiments?key=price&goal=buy")).body;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ variant: "a", users: 1, converted: 1, rate: 1 });
  expect(rows[0].low).toBeCloseTo(0.2065, 3);
  expect((await api(path + "/live")).body).toHaveLength(14);
  const url = path + "/users/buyer";
  expect((await app.request(url, { method: "DELETE" })).status).toBe(401);
  expect((await api(url, { method: "DELETE", body: { confirm: "wrong" } })).status).toBe(400);
  expect((await api(url, { method: "DELETE", body: { confirm: "buyer" } })).status).toBe(204);
  expect((await api(path + "/live")).body).toHaveLength(0);
  expect((await api("/api/apps/" + other.id + "/live")).body).toHaveLength(14);
});

it("has no crash-free rate when analytics is off, instead of one from the launches with errors", async () => {
  for (let i = 0; i < 5; i++) {
    const c = sdk(created.publicKey, { consent: { analytics: false } });
    if (i < 2) c.captureException(new Error("boom"), { fatal: true });
    await c.flush();
    c.close();
  }
  const { kpis } = (await api(`/api/apps/${created.id}/overview?days=7`)).body;
  expect(kpis).toMatchObject({ fatalErrors: 2, sessions: 0, crashFreeSessions: null, crashFreeUsers: null });
  const release = (await api(`/api/apps/${created.id}/release-health?days=7`)).body;
  expect(release.coverage).toMatchObject({ sessions: 0, linkedFatal: 0, unlinkedFatal: 2 });
});

it("rejects invalid gzip", async () => {
  const r = await app.request("/v1/ingest?gzip=1&key=" + created.publicKey, { method: "POST", body: "bad" });
  expect(r.status).toBe(400);
});

it("distinguishes malformed gzip JSON from an invalid batch", async () => {
  for (const [input, error] of [
    ["{", "invalid gzip batch"],
    ["null", "invalid batch"],
  ] as const) {
    const response = await app.request("/v1/ingest?gzip=1&key=" + created.publicKey, {
      method: "POST",
      body: Bun.gzipSync(input),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  }
});

it("rejects malformed RevenueCat JSON after authorization", async () => {
  const response = await app.request(`/v1/integrations/revenuecat/${created.id}`, {
    method: "POST",
    headers: { authorization: created.revenueCat.authorizationHeader },
    body: "{",
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid json" });
});

it("keeps issue bounds right when older errors arrive late", async () => {
  const now = nowMillis();
  const error = (id: string, ts: number, appVersion: string) => ({
    kind: "error",
    type: "TypeError",
    message: "late",
    fatal: false,
    id,
    ts,
    ctx: { appVersion },
  });
  const send = (events: unknown[]) =>
    app.request(`/v1/ingest?key=${created.publicKey}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
  expect((await send([error("new", now - DAY, "2.0.0")])).status).toBe(200);
  // An offline queue flushes an older error, then a middle one, after the newest was already stored.
  expect((await send([error("old", now - 5 * DAY, "1.0.0"), error("mid", now - 3 * DAY, "1.5.0")])).status).toBe(200);
  const [issue] = (await api("/api/apps/" + created.id + "/issues")).body;
  expect(issue).toMatchObject({
    total: 3,
    first_seen: now - 5 * DAY,
    last_seen: now - DAY,
    first_release: "1.0.0",
    last_release: "2.0.0",
  });
});

it("symbolicates by OTA update and keeps the original stack", async () => {
  const c = sdk(created.publicKey, { app: { version: "1", platform: "ios", updateId: "ota1" } });
  await c.ready;
  c.captureException({ name: "Error", message: "Oops", stack: "at run (main.js:1:1)" });
  await c.flush();
  c.close();
  const base = "/api/apps/" + created.id;
  const body = {
    release: "ota1",
    platform: "ios",
    file: "main.js",
    map: { version: 3, sources: ["src/Home.ts"], names: [], mappings: "AAAA" },
  };
  expect((await api(base + "/maps", { method: "PUT", body })).status).toBe(204);
  const id = (await api(base + "/issues")).body[0].id;
  const detail = (await api(base + "/issues/" + id)).body;
  expect(detail.latest.stack).toContain("src/Home.ts:1:1");
  expect(detail.latest.rawStack).toContain("main.js:1:1");
  expect(detail.releases[0].ota).toBe("ota1");
});

describe("Administration", () => {
  it("creates an app with a public key and its own RevenueCat webhook", () => {
    expect(created.publicKey).toMatch(/^pk_/);
    expect(created.revenueCat.webhookUrl).toBe(`https://pulso.example.com/v1/integrations/revenuecat/${created.id}`);
  });

  it("rejects ingestion with an unknown key", async () => {
    const res = await app.request("/v1/ingest?key=pk_nope", { method: "POST", body: JSON.stringify({ events: [] }) });
    expect(res.status).toBe(401);
  });
});

describe("SDK to dashboard", () => {
  it("analytics, sessions, identities and funnels", async () => {
    const a = sdk(created.publicKey, { app: { version: "2.0.0", platform: "ios" } });
    a.track("app_opened"); // still anonymous
    await a.identify("ana", { plan: "free" });
    a.screen("Home");
    a.track("paywall_viewed");
    a.track("purchase_completed", { plan: "pro" });
    await a.flush();
    const b = sdk(created.publicKey, { app: { version: "1.9.0", platform: "android" } });
    b.track("paywall_viewed");
    b.captureException(new Error("Timeout after 3000 ms"), {});
    b.captureException(new Error("Timeout after 5000 ms"), { fatal: true });
    await b.flush();

    const o = (await api(`/api/apps/${created.id}/overview?days=7`)).body;
    expect(o.kpis.activeUsers).toBe(2); // "ana" counts once: the anonymous activity was linked on identify
    expect(o.kpis.sessions).toBe(2);
    expect(o.kpis.crashFreeSessions).toBe(0.5);
    expect(o.topEvents.find((e: any) => e.name === "paywall_viewed")).toMatchObject({ count: 2, users: 2 });
    expect(o.platforms.map((p: any) => p.value).sort()).toEqual(["android", "ios"]);
    expect(o.daily).toHaveLength(7);

    const issues = (await api(`/api/apps/${created.id}/issues`)).body;
    expect(issues).toHaveLength(1); // both timeouts group into one issue
    expect(issues[0]).toMatchObject({ events: 2, fatal: 1 });
    const detail = (await api(`/api/apps/${created.id}/issues/${issues[0].id}`)).body;
    expect(detail.latest.stack).toContain("Error");
    expect(detail.versions[0].value).toBe("1.9.0");

    const funnel = (
      await api(`/api/apps/${created.id}/funnel`, { method: "POST", body: { steps: ["paywall_viewed", "purchase_completed"] } })
    ).body;
    expect(funnel.map((s: any) => s.users)).toEqual([2, 1]);
    expect(funnel[1].conversion).toBe(0.5);

    const ev = (await api(`/api/apps/${created.id}/events/purchase_completed?prop=plan`)).body;
    expect(ev.props).toEqual(["plan"]);
    expect(ev.values).toEqual([{ value: "pro", count: 1, users: 1 }]);

    const user = (await api(`/api/apps/${created.id}/users/ana`)).body;
    expect(user.traits).toEqual({ plan: "free" });
    expect(user.timeline.map((t: any) => t.title)).toEqual(expect.arrayContaining(["app_opened", "purchase_completed"]));
    a.close();
    b.close();
  });

  it("flag rules and rollout", async () => {
    const put = await api(`/api/apps/${created.id}/flags/new-paywall`, {
      method: "PUT",
      body: {
        type: "string",
        defaultValue: "control",
        rules: [
          {
            conditions: [
              { attr: "platform", op: "eq", value: "ios" },
              { attr: "appVersion", op: "version_gte", value: "2.0.0" },
            ],
            value: "v2",
          },
        ],
        rollout: { percentage: 100, value: "rollout" },
      },
    });
    expect(put.status).toBe(200);
    const bad = await api(`/api/apps/${created.id}/flags/x`, { method: "PUT", body: { type: "boolean", defaultValue: "no" } });
    expect(bad.status).toBe(400);

    const ios = sdk(created.publicKey, { app: { version: "2.1.0", platform: "ios" }, defaults: { "new-paywall": "control" } });
    const old = sdk(created.publicKey, { app: { version: "1.0.0", platform: "ios" }, defaults: { "new-paywall": "control" } });
    await Promise.all([ios.refreshFlags(), old.refreshFlags()]);
    expect(ios.getFlag("new-paywall")).toBe("v2");
    expect(old.getFlag("new-paywall")).toBe("rollout");
    ios.close();
    old.close();
  });

  it("feedback with a screenshot", async () => {
    const c = sdk(created.publicKey);
    await expect(c.reportBug({ message: "  " })).rejects.toThrow(/Message cannot be empty/);
    const png = "data:image/png;base64," + Buffer.from("fake-png").toString("base64");
    const res = await c.reportBug({ message: "No carga el perfil", screenshot: png });
    expect(res.queued).toBe(false);
    const list = (await api(`/api/apps/${created.id}/feedback`)).body;
    expect(list[0]).toMatchObject({ kind: "bug", message: "No carga el perfil", has_screenshot: 1 });
    const img = await app.request(`/api/apps/${created.id}/feedback/${list[0].id}/screenshot`, {
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await img.arrayBuffer()).toString()).toBe("fake-png");
    c.close();
  });
});

describe("RevenueCat", () => {
  it("checks authorization, deduplicates events and calculates revenue, MRR and trial conversion", async () => {
    const auth = created.revenueCat.authorizationHeader;
    const now = nowMillis();
    expect((await rcEvent(created.id, "wrong", { id: "x", type: "TEST" })).status).toBe(401);
    expect(((await (await rcEvent(created.id, auth, { id: "t", type: "TEST" })).json()) as any).stored).toBe(false);

    // The user opens the app and their anonymous RevenueCat ID is linked.
    const c = sdk(created.publicKey, { app: { platform: "android" } });
    await c.identify("luis");
    c.linkRevenueCat("$RCAnonymousID:luis");
    c.captureException(new Error("crash"), { fatal: true });
    await c.flush();

    const sub = {
      app_user_id: "$RCAnonymousID:luis",
      original_app_user_id: "$RCAnonymousID:luis",
      product_id: "pro_monthly",
      original_transaction_id: "otx1",
    };
    await rcEvent(created.id, auth, {
      ...sub,
      id: "e1",
      type: "INITIAL_PURCHASE",
      period_type: "TRIAL",
      price: 0,
      purchased_at_ms: now - 10 * DAY,
      expiration_at_ms: now - 3 * DAY,
      event_timestamp_ms: now - 10 * DAY,
    });
    const renewal = {
      ...sub,
      id: "e2",
      type: "RENEWAL",
      period_type: "NORMAL",
      is_trial_conversion: true,
      price: 9.99,
      price_in_purchased_currency: 9.99,
      currency: "USD",
      commission_percentage: 0.15,
      tax_percentage: 0.1,
      purchased_at_ms: now - 3 * DAY,
      expiration_at_ms: now + 27 * DAY,
      event_timestamp_ms: now - 3 * DAY,
      country_code: "MX",
    };
    await rcEvent(created.id, auth, renewal);
    await rcEvent(created.id, auth, renewal); // RevenueCat retry: ignored
    // Another user (identified with the same ID in RevenueCat) buys and asks for a refund.
    await rcEvent(created.id, auth, {
      app_user_id: "maria",
      product_id: "pro_yearly",
      original_transaction_id: "otx2",
      id: "e3",
      type: "INITIAL_PURCHASE",
      period_type: "NORMAL",
      price: 59.99,
      purchased_at_ms: now - 2 * DAY,
      expiration_at_ms: now + 363 * DAY,
      event_timestamp_ms: now - 2 * DAY,
    });
    await rcEvent(created.id, auth, {
      app_user_id: "maria",
      product_id: "pro_yearly",
      original_transaction_id: "otx2",
      id: "e4",
      type: "CANCELLATION",
      cancel_reason: "CUSTOMER_SUPPORT",
      price: -59.99,
      event_timestamp_ms: now - DAY,
      expiration_at_ms: now - DAY,
    });
    // Sandbox does not count by default.
    await rcEvent(created.id, auth, {
      app_user_id: "qa",
      product_id: "pro_monthly",
      id: "e5",
      type: "INITIAL_PURCHASE",
      period_type: "NORMAL",
      price: 9.99,
      environment: "SANDBOX",
      purchased_at_ms: now,
      expiration_at_ms: now + 30 * DAY,
      event_timestamp_ms: now,
    });

    const r = (await api(`/api/apps/${created.id}/revenue?days=30`)).body;
    expect(r.kpis).toMatchObject({
      grossRevenue: 69.98,
      refunds: -59.99,
      netRevenue: 9.99,
      activeSubscriptions: 1,
      trialsStarted: 1,
      trialConversions: 1,
      newPaidSubscriptions: 2, // maria bought directly, luis converted from a trial
      payersWithCrashes: 1,
    });
    expect(r.kpis.mrr).toBeCloseTo(10.14, 1); // 9.99 for a 30-day period → monthly
    expect(r.kpis.proceeds).toBeCloseTo(9.99 * 0.75, 1); // the refunded purchase cancels out
    expect(r.byPlatform).toEqual(expect.arrayContaining([{ key: "android", revenue: 9.99 }]));
    expect(r.recent.find((x: any) => x.id === "e2").user_key).toBe("luis");

    const withSandbox = (await api(`/api/apps/${created.id}/revenue?days=30&sandbox=1`)).body;
    expect(withSandbox.kpis.grossRevenue).toBe(79.97);

    const portfolio = (await api("/api/portfolio?days=30")).body;
    expect(portfolio.apps[0]).toMatchObject({ name: "Mi App", netRevenue: 9.99, activeSubscriptions: 1 });

    // The days of both add up to the net revenue they show.
    const overview = (await api(`/api/apps/${created.id}/overview?days=30`)).body;
    const net = (daily: { revenue: number; refunds: number }[]) => daily.reduce((n, d) => n + d.revenue + d.refunds, 0);
    expect(net(overview.daily)).toBeCloseTo(9.99, 2);
    expect(net(portfolio.apps[0].daily)).toBeCloseTo(9.99, 2);
    c.close();
  });

  it("verifies HMAC signatures when a secret is configured", async () => {
    await api(`/api/apps/${created.id}`, { method: "PATCH", body: { rcSigningSecret: "whsec_1" } });
    const auth = created.revenueCat.authorizationHeader;
    const body = JSON.stringify({
      api_version: "1.0",
      event: { id: "s1", type: "RENEWAL", app_user_id: "u", product_id: "p", price: 1, event_timestamp_ms: nowMillis() },
    });
    const t = Math.floor(nowMillis() / 1000);
    const sign = async (secret: string) => {
      const key = await crypto.subtle.importKey("raw", Buffer.from(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = await crypto.subtle.sign("HMAC", key, Buffer.from(`${t}.${body}`));
      return `t=${t},v1=${Buffer.from(signature).toString("hex")}`;
    };
    const send = (sig: string) =>
      app.request(`/v1/integrations/revenuecat/${created.id}`, {
        method: "POST",
        headers: { authorization: auth, "x-revenuecat-webhook-signature": sig },
        body,
      });
    expect((await send(await sign("otro"))).status).toBe(401);
    expect((await send(await sign("whsec_1"))).status).toBe(200);
  });
});
