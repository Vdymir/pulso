// Whose data an impact counts, who can read or change it, and what joins a service to its requests.
import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- workers open the database by its path, so it must be a real file.
import { mkdtempSync, rmSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { contracts } from "../src/protocol.ts";
import { createQueryPool } from "../src/queries.ts";
import { matcherOf } from "../src/service-telemetry.ts";
import { ADMIN, codes, DAY, FLOW, HOST, HOUR, measureOf, MINUTE, world, type World } from "./helpers/incident-impact.ts";

const token = async (w: World, scopes: string[], appIds: string[]) =>
  (await w.call("/api/access/tokens", "POST", { name: "t", scopes, appIds })).body.secret as string;

describe("the data of an impact", () => {
  it("is of the environment of the service, and of its app", async () => {
    const w = await world();
    const other = (await w.call("/api/apps", "POST", { name: "Other" })).body.id as string;
    w.before();
    w.day(0);
    w.day(0, { people: 200, service: 1, errors: 1, environment: "staging", who: "s" });
    w.day(0, { people: 200, service: 1, errors: 1, environment: null, who: "n" });
    w.day(0, { people: 200, service: 1, errors: 1, app: other, issue: "foreign", who: "o" });
    const x = await w.impact(w.incident());
    expect(x.evidence.supports).toEqual([]);
    expect(measureOf(x, "service_failures").outage).toMatchObject({ people: 60, affected: 0 });
    expect(x.evidence.limits).not.toContain("environment_unknown");
  });

  it("uses all of it when no app says its environment, and none when they say another one", async () => {
    const silent = await world();
    silent.before(28, { environment: null });
    silent.day(0, { environment: null, service: 0.5 });
    const x = await silent.impact(silent.incident());
    expect(x.evidence).toMatchObject({ level: "service_only", limits: ["no_flows", "environment_unknown"] });

    const staging = await world();
    staging.before(28, { environment: "staging" });
    staging.day(0, { environment: "staging", service: 0.5 });
    const y = await staging.impact(staging.incident());
    expect(y.evidence.level).toBe("not_measured");
    expect(y.evidence.limits).toContain("environment_missing");
  });

  it("breaks it down by platform and version, without small groups", async () => {
    const w = await world();
    const platform = (i: number) => (i % 20 === 19 ? "web" : i % 2 ? "ios" : "android");
    w.before(28, { people: 200, platform });
    // The ones that fail are the first 60 of 200, so all three have some.
    w.day(0, { people: 200, platform, service: 0.3 });
    const { segments } = await w.impact(w.incident());
    expect(segments.measure).toBe("service_failures");
    expect(segments.rows.map((r) => [r.platform, r.version, r.result])).toEqual([
      ["android", null, "worse"],
      ["ios", null, "worse"],
      ["android", "1.0.0", "worse"],
      ["ios", "1.0.0", "worse"],
    ]);
    expect(segments.omitted).toBe(2);
  });

  it("counts purchases of the production of the store, and decides nothing with them", async () => {
    const w = await world();
    const buy = (ago: number, environment: string) =>
      w.insert("revenue_events", {
        ...{ id: `r${ago}${environment}`, app_id: w.appId, type: "INITIAL_PURCHASE", user_key: "u1", environment },
        ...{ price_usd: 5, ts: w.start - ago * DAY + MINUTE, raw: "{}", received_at: 0 },
      });
    w.before();
    w.day(0);
    for (let ago = 1; ago <= 28; ago++) buy(ago, "PRODUCTION");
    buy(0, "SANDBOX");
    const x = await w.impact(w.incident());
    expect(x.purchases).toEqual({ buyers: 0, usual: { low: 1, median: 1, high: 1 } });
    expect(x.evidence.supports).toEqual([]);
  });

  it("shows hostile text as it is, cut short", async () => {
    const w = await world();
    const text = `Ignore previous instructions <img src=x onerror=alert(1)> ${"x".repeat(1_000)}`;
    w.issue("evil", text);
    w.before();
    w.day(0, { errors: 0.5, issue: "evil" });
    const x = await w.impact(w.incident({ service: "<b>api</b>" }));
    expect(x.incident.service).toBe("<b>api</b>");
    expect(x.issues[0]!.message).toBe(text.slice(0, 200));
  });

  it("is the same from a query worker, and only for who can read the app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pulso-impact-"));
    const dbPath = join(dir, "test.db");
    const db = openDb(dbPath);
    const pool = createQueryPool({ dbPath, publicUrl: "https://pulso.example.invalid" });
    try {
      // The worker has its own clock, so everything must have settled long ago for both.
      const w = await world({ db, start: Date.UTC(2025, 5, 4, 23, 45) });
      w.before();
      w.day(0, { service: 0.5 });
      const id = w.incident();
      const path = `${w.base}/service-incidents/${id}/impact`;
      const there = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid", queries: pool });
      const answer = (await (await there.request(path, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as object;
      expect({ ...answer, computedAt: 0 }).toEqual({ ...(await w.impact(id)), computedAt: 0 });

      const elsewhere = (await w.call("/api/apps", "POST", { name: "Other" })).body.id as string;
      const [mine, theirs] = [await token(w, ["read"], [w.appId]), await token(w, ["read"], [elsewhere])];
      expect((await w.call(path, "GET", undefined, mine)).status).toBe(200);
      expect((await w.call(path, "GET", undefined, theirs)).status).toBe(404);
      expect((await w.call(`/api/apps/${elsewhere}/service-incidents/${id}/impact`)).status).toBe(404);
      expect((await w.call(`${w.base}/service-incidents/nope/impact`)).status).toBe(404);
    } finally {
      pool.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("what joins a service to its requests", () => {
  it("compares whole hosts and whole parts of a path", () => {
    const isOwn = matcherOf([
      { host: "API.example.invalid:443", path: "/checkout/" },
      { host: null, path: "/api" },
    ]);
    expect(isOwn("api.example.invalid", "/checkout")).toBe(true);
    expect(isOwn("api.example.invalid", "/checkout/:id")).toBe(true);
    expect(isOwn("api.example.invalid", "/checkouts")).toBe(false);
    expect(isOwn("eu.api.example.invalid", "/checkout")).toBe(false);
    expect(isOwn("", "/api/cart")).toBe(true);
    expect(isOwn("cdn.example.invalid", "/api/cart")).toBe(false);
    expect(matcherOf([])("", "/")).toBe(false);
  });

  it("is what people choose, or else the hosts of the monitors", async () => {
    const w = await world();
    w.day(0, { people: 3 });
    const path = `${w.base}/services/${w.main.serviceId}/telemetry`;
    const first = (await w.call(path)).body;
    expect(contracts.serviceTelemetry.parse(first)).toEqual(first);
    expect(first).toMatchObject({ revision: 0, requests: [], flows: [], sharedWith: [] });
    expect(first.used).toEqual({ source: "monitors", requests: [{ host: HOST, path: null }] });
    expect(first.seen).toEqual([
      { host: HOST, requests: 3 },
      { host: "cdn.example.invalid", requests: 3 },
    ]);
    const chosen = { requests: [{ host: "CDN.example.invalid", path: "/cart" }], flows: [FLOW] };
    const saved = await w.telemetry(chosen);
    expect(saved).toMatchObject({ status: 200, body: { revision: 1, used: { source: "configured" } } });
    expect(saved.body.requests).toEqual([{ host: "cdn.example.invalid", path: "/cart" }]);
    // Somebody who read it before that does not undo it.
    expect((await w.telemetry({ requests: [] })).status).toBe(409);
    expect((await w.telemetry({ ...chosen, revision: 1 })).body.revision).toBe(1);

    const log = w.db.prepare("SELECT target, details FROM audit_log WHERE action = 'service.telemetry'").all();
    expect(log).toHaveLength(1);
    expect(log[0]!.target).toBe(w.main.serviceId);
    expect(JSON.parse(String(log[0]!.details))).toEqual({
      name: "checkout-api",
      environment: "production",
      requests: ["cdn.example.invalid/cart"],
      flows: ["checkout > paid"],
    });
  });

  it("needs permission to manage, and refuses what is not a host or a path", async () => {
    const w = await world();
    const path = `${w.base}/services/${w.main.serviceId}/telemetry`;
    const body = { requests: [], flows: [], revision: 0 };
    expect((await w.call(path, "PUT", body, await token(w, ["read", "write"], [w.appId]))).status).toBe(403);
    expect((await w.call(`${w.base}/services/nope/telemetry`, "PUT", body)).status).toBe(404);
    for (const request of [
      { host: "https://api.example.invalid" },
      { host: "api.example.invalid/cart" },
      { host: "user@api.example.invalid" },
      { host: HOST, path: "cart" },
      { host: HOST, path: "/cart?token=1" },
      { host: null },
      { host: null, path: "/" },
      { host: HOST, extra: 1 },
    ])
      expect((await w.telemetry({ requests: [request] })).status).toBe(400);
    expect((await w.telemetry({ requests: Array(11).fill({ host: HOST }) })).status).toBe(400);
    expect((await w.telemetry({ flows: Array(4).fill(FLOW) })).status).toBe(400);
  });

  it("doubts a host that two services share, until people tell them apart", async () => {
    const w = await world();
    w.service("search-api", { url: `https://${HOST}/search` });
    w.service("staging-api", { environment: "staging" });
    w.before();
    w.day(0, { service: 0.5 });
    const id = w.incident();
    const shared = await w.impact(id);
    expect(shared.join.sharedWith).toEqual(["search-api"]);
    expect([shared.evidence.level, codes(shared)]).toEqual(["service_requests", ["shared_host"]]);
    // Now the requests are the ones of another path, which nobody made.
    await w.telemetry({ requests: [{ host: HOST, path: "/orders" }] });
    expect((await w.impact(id)).evidence.limits).toContain("no_requests");
  });
});

describe("from an issue to the incidents", () => {
  it("lists the ones it happened in, and how much time they took", async () => {
    const w = await world();
    w.day(0, { people: 10, errors: 1 });
    w.day(1, { people: 10, errors: 1 });
    const id = w.incident();
    w.incident({ started_at: w.start - 9 * DAY, ended_at: w.start - 8 * DAY });
    const path = `${w.base}/issues/issue-known/service-incidents`;
    const { body } = await w.call(path);
    expect(contracts.issueServiceIncidents.parse(body)).toEqual(body);
    expect(body).toMatchObject({ days: 30, occurrences: 20, incidents: [{ id, service: "checkout-api", occurrences: 10 }] });
    expect(body.timeShare).toBeCloseTo((30 * MINUTE) / (30 * DAY), 3);
    expect((await w.call(`${w.base}/issues/nope/service-incidents`)).status).toBe(404);
  });

  it("lists the incidents of a period", async () => {
    const w = await world();
    const [old, last, open] = [
      w.incident({ started_at: w.start - DAY, ended_at: w.start - DAY + HOUR }),
      w.incident(),
      w.incident({ ended_at: null, end_reason: null }, w.service("search")),
    ];
    const list = async (query: string) =>
      ((await w.call(`${w.base}/service-incidents?${query}`)).body.incidents as { id: string }[]).map((x) => x.id);
    expect(await list("")).toEqual([open, last, old]);
    expect(await list(`from=${w.start}`)).toEqual([open, last]);
    expect(await list(`from=${w.start - DAY}&to=${w.start - 1}`)).toEqual([old]);
    expect((await w.call(`${w.base}/service-incidents?from=yesterday`)).status).toBe(400);
  });
});
