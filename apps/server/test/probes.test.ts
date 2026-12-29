// External probes on the side of the server: credentials, reports, silence and what /health says.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- IDs like the ones that the probe makes.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { parseDestinations } from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { BACKGROUND_LIMITS_MS, createBackground } from "../src/background.ts";
import { type DB, openDb } from "../src/db.ts";
import { PROBE_LIMITS, type ProbeView } from "../src/probe-schemas.ts";
import { DAY } from "../src/util.ts";

const ADMIN = "adm_test";
const MINUTE = 60_000;
/** One minute before midnight in UTC. */
const START = Date.UTC(2026, 11, 31, 23, 59);
const open: DB[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const setUp = () => {
  const w = { now: START, elapsed: 0, reply: 200, sent: [] as any[] };
  const db = openDb(":memory:");
  open.push(db);
  const app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => w.now,
    elapsed: () => w.elapsed,
    alertDestinations: parseDestinations(
      JSON.stringify([
        { id: "ops", name: "Ops", type: "webhook", url: "https://hooks.example.invalid/x" },
        { id: "es", name: "Es", type: "webhook", url: "https://hooks.example.invalid/es", locale: "es" },
        { id: "gh", name: "Issues", type: "github", repo: "a/b", token: "t" },
      ]),
    ),
    alertFetch: async (_, init) => {
      const body = await new Response(init?.body).text();
      if (w.reply < 300) w.sent.push(JSON.parse(body));
      return new Response(null, { status: w.reply });
    },
  });
  const call = async (path: string, init: { method?: string; bearer?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
      ...(init.body === undefined ? {} : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  const create = async (body: Record<string, unknown> = {}) =>
    (await call("/api/probes", { body: { name: "Office", ...body } })).body as { probe: ProbeView; secret: string };
  const send = (bearer: string, body: unknown) => {
    w.now += PROBE_LIMITS.minGapMs;
    return call("/v1/probe/report", { bearer, body });
  };
  const probes = async () => (await call("/api/probes")).body.probes as ProbeView[];
  const tick = async (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      w.now += MINUTE;
      await Effect.runPromise(app.probeAlerts.tick());
    }
    return w.sent.splice(0).map((m) => m.kind);
  };
  return Object.assign(w, { db, app, call, create, send, probes, tick });
};

const report = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sentAt: START,
  everySeconds: 300,
  state: "ok",
  pausedForSeconds: null,
  outages: [],
  ...over,
});
const outage = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  kind: "down",
  reason: "timeout",
  startedAgoMs: 30 * MINUTE,
  lastFailureAgoMs: 11 * MINUTE,
  endedAgoMs: 10 * MINUTE,
  upMs: 0,
  ...over,
});

describe("the credential of a probe", () => {
  it("only sends reports", async () => {
    const w = setUp();
    const { secret, probe } = await w.create();
    expect(secret).toStartWith("prb_");
    for (const route of ["/api/probes", "/api/apps", "/api/system", "/api/auth/session", "/api/access/tokens"])
      expect((await w.call(route, { bearer: secret })).status).toBe(401);
    expect((await w.send(secret, report())).body).toEqual({ accepted: [] });
    // Kept as a hash, and never shown again.
    expect(JSON.stringify(w.db.prepare("SELECT * FROM probes").all())).not.toContain(secret);
    expect(JSON.stringify((await w.call("/api/probes")).body)).not.toContain(secret);
    expect(JSON.stringify(w.db.prepare("SELECT * FROM audit_log").all())).not.toContain(secret);
    expect((await w.probes())[0]).toMatchObject({ id: probe.id, state: "reporting", createdBy: "owner" });
  });

  it("is the only one that sends them", async () => {
    const w = setUp();
    await w.create();
    const token = (await w.call("/api/access/tokens", { body: { name: "t", scopes: ["read", "write"] } })).body.secret;
    for (const bearer of [ADMIN, token, "prb_", `prb_${"x".repeat(43)}`, ""])
      expect((await w.send(bearer, report())).status).toBe(401);
    expect((await w.probes())[0]?.state).toBe("waiting");
  });

  it("stops working when it is replaced or its probe is deleted", async () => {
    const w = setUp();
    const { probe, secret } = await w.create();
    await w.send(secret, report({ outages: [outage()] }));
    const next = (await w.call(`/api/probes/${probe.id}/credential`, { method: "POST" })).body;
    expect((await w.send(secret, report())).status).toBe(401);
    expect((await w.send(next.secret, report())).status).toBe(200);
    expect((await w.probes())[0]?.outages).toHaveLength(1);
    expect((await w.call(`/api/probes/${probe.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await w.send(next.secret, report())).status).toBe(401);
    expect(w.db.prepare("SELECT COUNT(*) n FROM probe_outages").get()).toEqual({ n: 0 });
  });
});

describe("who manages probes", () => {
  it("is only an admin of the server, and it is in the audit log", async () => {
    const w = setUp();
    const { probe } = await w.create({ destinations: ["ops"] });
    const all = ["read", "write", "sourcemaps", "manage"];
    const token = (await w.call("/api/access/tokens", { body: { name: "t", scopes: all } })).body.secret;
    const routes: [string, string][] = [
      ["GET", "/api/probes"],
      ["POST", "/api/probes"],
      ["PUT", `/api/probes/${probe.id}`],
      ["POST", `/api/probes/${probe.id}/credential`],
      ["DELETE", `/api/probes/${probe.id}`],
    ];
    for (const [method, path] of routes) expect((await w.call(path, { method, bearer: token })).status).toBe(403);
    const changed = await w.call(`/api/probes/${probe.id}`, {
      method: "PUT",
      body: { name: "Home", destinations: ["es", "es"] },
    });
    expect(changed.body).toMatchObject({ name: "Home", destinations: ["es"] });
    await w.call(`/api/probes/${probe.id}/credential`, { method: "POST" });
    await w.call(`/api/probes/${probe.id}`, { method: "DELETE" });
    const actions = w.db.prepare("SELECT action, target FROM audit_log WHERE action GLOB 'probe.*' ORDER BY seq").all();
    expect(actions).toEqual(["create", "update", "rotate", "delete"].map((a) => ({ action: `probe.${a}`, target: probe.id })));
  });

  it("gets clear refusals", async () => {
    const w = setUp();
    const post = async (body: unknown) => (await w.call("/api/probes", { body })).status;
    expect(await post({})).toBe(400);
    expect(await post({ name: "a\nb" })).toBe(400);
    expect(await post({ name: "a", destinations: ["nope"] })).toBe(400);
    expect(await post({ name: "a", destinations: ["gh"] })).toBe(400);
    expect((await w.call("/api/probes/none", { method: "PUT", body: { name: "a" } })).status).toBe(404);
    expect((await w.call("/api/probes/none", { method: "DELETE" })).status).toBe(404);
    expect((await w.call("/api/probes/none/credential", { method: "POST" })).status).toBe(404);
    expect((await w.call("/api/probes")).body.destinations.map((d: { id: string }) => d.id)).toEqual(["ops", "es"]);
    for (let i = 0; i < PROBE_LIMITS.probes; i++) expect(await post({ name: `p${i}` })).toBe(201);
    expect(await post({ name: "one more" })).toBe(409);
  });
});

describe("a report", () => {
  it("counts back from the clock of the server, whatever the one of the probe says", async () => {
    const w = setUp();
    const { secret } = await w.create();
    await w.send(secret, report({ sentAt: START - 400 * DAY, pausedForSeconds: 60, outages: [outage()] }));
    const [probe] = await w.probes();
    expect(probe!.outages[0]).toMatchObject({
      startedAt: w.now - 30 * MINUTE,
      lastFailureAt: w.now - 11 * MINUTE,
      endedAt: w.now - 10 * MINUTE,
      receivedAt: w.now,
    });
    expect(probe!.clockOffsetMs).toBe(START - 400 * DAY - w.now);
    expect(probe!.pausedUntil).toBe(w.now + 60_000);
  });

  it("that comes twice counts once, with the times of the first", async () => {
    const w = setUp();
    const { secret } = await w.create();
    const one = outage();
    await w.send(secret, report({ outages: [one] }));
    const [before] = (await w.probes())[0]!.outages;
    w.now += 7 * MINUTE;
    expect((await w.send(secret, report({ outages: [one, one] }))).body.accepted).toEqual([one.id, one.id]);
    expect((await w.probes())[0]!.outages).toEqual([before!]);
  });

  it("does not touch the outages of another probe with the same ID", async () => {
    const w = setUp();
    const [a, b] = [await w.create(), await w.create()];
    const one = outage();
    await w.send(a.secret, report({ outages: [one] }));
    await w.send(b.secret, report({ outages: [{ ...one, reason: "dns" }] }));
    expect((await w.probes()).map((p) => p.outages[0]?.reason).toSorted()).toEqual(["dns", "timeout"]);
  });

  it("puts times that contradict each other in order", async () => {
    const w = setUp();
    const { secret } = await w.create();
    await w.send(
      secret,
      report({ outages: [outage({ startedAgoMs: 1, lastFailureAgoMs: 9_000, endedAgoMs: 5_000, upMs: DAY })] }),
    );
    const [o] = (await w.probes())[0]!.outages;
    expect(o!.startedAt).toBeLessThanOrEqual(o!.lastFailureAt);
    expect(o!.lastFailureAt).toBeLessThanOrEqual(o!.endedAt);
    expect(o!.upMs).toBeLessThanOrEqual(o!.endedAt - o!.startedAt);
  });

  it("is refused when it is not one", async () => {
    const w = setUp();
    const { secret } = await w.create();
    const wrong: unknown[] = [
      "{",
      null,
      report({ version: 2 }),
      report({ everySeconds: 1 }),
      report({ everySeconds: 1e9 }),
      report({ state: "down" }),
      report({ pausedForSeconds: 1e9 }),
      report({ outages: [outage({ id: "../x" })] }),
      report({ outages: [outage({ reason: "<script>" })] }),
      report({ outages: [outage({ startedAgoMs: -1 })] }),
      report({ outages: [outage({ startedAgoMs: 1e15 })] }),
      report({ outages: Array.from({ length: 11 }, () => outage()) }),
    ];
    for (const body of wrong) expect((await w.send(secret, body)).status).toBe(422);
    expect((await w.send(secret, "x".repeat(PROBE_LIMITS.reportBytes + 1))).status).toBe(413);
    expect((await w.probes())[0]).toMatchObject({ state: "waiting", outages: [] });
  });

  it("cannot come too often or fill the storage", async () => {
    const w = setUp();
    const { secret } = await w.create();
    expect((await w.send(secret, report())).status).toBe(200);
    const early = await w.call("/v1/probe/report", { bearer: secret, body: report() });
    expect([early.status, early.headers.get("retry-after")]).toEqual([429, "5"]);
    for (let i = 0; i < 25; i++)
      await w.send(secret, report({ outages: Array.from({ length: 10 }, (_, k) => outage({ endedAgoMs: k })) }));
    expect(w.db.prepare("SELECT COUNT(*) n FROM probe_outages").get()).toEqual({ n: PROBE_LIMITS.outages });
    expect((await w.probes())[0]!.outages).toHaveLength(PROBE_LIMITS.shownOutages);
    w.now += 800 * DAY;
    await Effect.runPromise(w.app.pruneMonitors);
    expect(w.db.prepare("SELECT COUNT(*) n FROM probe_outages").get()).toEqual({ n: 0 });
  });
});

describe("a probe that stops reporting", () => {
  it("is told once to its destinations, and so is its return", async () => {
    const w = setUp();
    const { secret } = await w.create({ destinations: ["ops", "es"] });
    // Nobody expects one that never reported.
    expect(await w.tick(60)).toEqual([]);
    await w.send(secret, report());
    expect(await w.tick(14)).toEqual([]);
    expect(await w.tick(3)).toEqual(["probe_silent", "probe_silent"]);
    expect((await w.probes())[0]?.state).toBe("silent");
    expect(await w.tick(600)).toEqual([]);
    await w.send(secret, report());
    expect(await w.tick(5)).toEqual(["probe_silent_recovered", "probe_silent_recovered"]);
    expect(await w.tick(5)).toEqual([]);
  });

  it("says which one, in the language of the destination and apart from the apps", async () => {
    const w = setUp();
    const { secret } = await w.create({ destinations: ["ops", "es"] });
    await w.send(secret, report());
    for (let i = 0; i < 20; i++) {
      w.now += MINUTE;
      await Effect.runPromise(w.app.probeAlerts.tick());
    }
    expect(w.sent.map((m) => [m.app.id, m.title]).toSorted()).toEqual([
      ["pulso", "[Pulso] A probe stopped reporting"],
      ["pulso", "[Pulso] Una sonda dejó de informar"],
    ]);
    expect(w.sent.map((m) => m.text).join()).toContain("“Office” last reported on 2026-12-31 23:59 UTC");
    expect(w.db.prepare("SELECT COUNT(*) n FROM alert_deliveries").get()).toEqual({ n: 0 });
  });

  it("is given the time that it asks for", async () => {
    const w = setUp();
    const { secret } = await w.create({ destinations: ["ops"] });
    await w.send(secret, report({ everySeconds: 3_600 }));
    expect(await w.tick(179)).toEqual([]);
    expect(await w.tick(3)).toEqual(["probe_silent"]);
  });

  it("is not blamed for the time that Pulso was down or asleep", async () => {
    const w = setUp();
    const { secret } = await w.create({ destinations: ["ops"] });
    await w.send(secret, report());
    await w.tick(2);
    w.now += 10 * 60 * MINUTE;
    expect(await w.tick(14)).toEqual([]);
    await w.send(secret, report());
    expect(await w.tick(10)).toEqual([]);
  });

  it("is told later if the destination fails, and its return only to who heard it", async () => {
    const w = setUp();
    const { secret } = await w.create({ destinations: ["ops"] });
    await w.send(secret, report());
    w.reply = 500;
    expect(await w.tick(17)).toEqual([]);
    w.reply = 200;
    expect(await w.tick(10)).toEqual(["probe_silent"]);

    await w.send(secret, report());
    await w.tick(1);
    w.reply = 404;
    expect(await w.tick(60)).toEqual([]);
    w.reply = 200;
    expect(await w.tick(60)).toEqual([]);
    await w.send(secret, report());
    expect(await w.tick(5)).toEqual([]);
    const failed = w.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'alert.failed'").get();
    expect(failed).toEqual({ n: 1 });
  });
});

describe("GET /health", () => {
  it("only says how the work in the background goes when it is asked", async () => {
    const w = setUp();
    w.app.background.expect("alerts", "monitors");
    expect((await w.call("/health")).body).toEqual({ ok: true });
    expect((await w.call("/health?background=1")).body).toEqual({ ok: true, background: "ok" });
    w.elapsed += BACKGROUND_LIMITS_MS.monitors + 1;
    w.app.background.beat("alerts");
    const stopped = await w.call("/health?background=1");
    // Not an error: something that restarts containers must not act on it.
    expect([stopped.status, stopped.body]).toEqual([200, { ok: true, background: "stalled" }]);
    expect((await w.call("/health")).body).toEqual({ ok: true });
    w.app.background.beat("monitors");
    expect((await w.call("/health?background=1")).body.background).toBe("ok");
  });

  it("does not wait for a task that this process does not run", () => {
    let elapsed = 0;
    const background = createBackground(() => elapsed);
    background.beat("monitors");
    elapsed = DAY;
    expect(background.state()).toBe("ok");
  });
});
