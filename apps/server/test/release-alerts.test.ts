import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { parseDestinations } from "../src/alerts.ts";
import type { Config } from "../src/config.ts";
import { describeRelease } from "../src/release-alert-text.ts";
import { ADMIN } from "./helpers/ota.ts";
import { FEW, HOUR, type Rollout, rollout } from "./helpers/release-recommendation.ts";

const alertDestinations = parseDestinations(
  JSON.stringify([
    { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso", secret: "whsec_0123456789abcdef" },
    { id: "spanish", name: "Slack", type: "slack", url: "https://hooks.slack.com/services/T000/B000/x", locale: "es" },
    { id: "issues", name: "Issues", type: "github", repo: "example/app", token: "ghp_0123456789abcdef" },
  ]),
);
/** A rollout with 120 people on each side and a rule. Everything that is sent stays in `sent`. */
const alerting = async (crash: number, rule: object = {}, config: Partial<Config> = {}) => {
  const sent: string[] = [];
  const alertFetch = async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(await (input instanceof Request ? input : new Request(String(input), init)).text());
    return new Response(null);
  };
  const r = await rollout({ alertDestinations, alertFetch, ...config });
  await r.settings(FEW);
  await r.seen(r.stable, "a", 120);
  await r.seen(r.candidate, "b", 120, { crash });
  const add = (body: object) =>
    r.call(`${r.base}/alerts`, { method: "POST", body: { name: "Rollouts", kind: "release", destinations: ["hook"], ...body } });
  const { body: saved } = await add(rule);
  const tick = () => Effect.runPromise(r.app.releaseAlerts.tick());
  const queued = () =>
    (r.db.prepare("SELECT dedup_key FROM alert_deliveries ORDER BY rowid").all() as { dedup_key: string }[]).map((x) =>
      x.dedup_key.split(":").at(-1),
    );
  const ruleNow = async () => (await r.call(`${r.base}/alerts`)).body.rules[0];
  /** To the next check, where the same people are read again. */
  const nextCheck = () => (r.clock.now += 6 * HOUR);
  return { ...r, sent, add, saved, tick, queued, ruleNow, nextCheck };
};
const everyone = (r: Rollout) => r.db.prepare("UPDATE ota_rollouts SET status = 'completed', percentage = 100").run();

describe("alerts about releases", () => {
  it("notify once about each action, and never touch the rollout", async () => {
    const r = await alerting(40);
    expect(r.saved).toMatchObject({ kind: "release", minAction: "investigate", state: "ok" });
    const before = r.otaState();
    await r.tick();
    expect(r.queued()).toEqual(["consider_rollback"]);
    expect(await r.ruleNow()).toMatchObject({ state: "firing", lastEvaluatedAt: r.clock.now, lastFiredAt: r.clock.now });
    await r.tick();
    r.nextCheck();
    await r.tick();
    expect(r.queued()).toEqual(["consider_rollback"]);
    await Effect.runPromise(r.app.alerts.dispatch());
    expect(r.sent).toHaveLength(1);
    const text = r.sent[0]!;
    expect(text).toContain("Consider a rollback");
    expect(text).toContain(r.stable);
    expect(text).toContain("/releases/recommendations");
    expect(r.otaState()).toBe(before);
  });

  it("notify again only when the recommendation is more urgent", async () => {
    const r = await alerting(40);
    const incident = await r.call(`${r.base}/external-incidents`, {
      method: "POST",
      body: { title: "Outage", startedAt: 1_000 },
    });
    await r.tick();
    expect(r.queued()).toEqual(["pause"]);
    await r.call(`${r.base}/external-incidents/${incident.body.id}`, { method: "DELETE" });
    r.nextCheck();
    await r.tick();
    expect(r.queued()).toEqual(["pause", "consider_rollback"]);
    await r.call(`${r.base}/external-incidents`, { method: "POST", body: { title: "Outage", startedAt: 1_000 } });
    r.nextCheck();
    await r.tick();
    expect(r.queued()).toEqual(["pause", "consider_rollback"]);
  });

  it("respect the least urgent action of the rule", async () => {
    const r = await alerting(40, { minAction: "consider_rollback" });
    await r.call(`${r.base}/ota`, { method: "PUT", body: { enabled: false } });
    await r.tick();
    expect(r.queued()).toEqual([]);
    expect((await r.ruleNow()).state).toBe("ok");
  });

  it("say nothing about a release without bad news, or without enough data", async () => {
    const r = await alerting(0);
    await r.tick();
    expect(r.queued()).toEqual([]);
    expect(await r.ruleNow()).toMatchObject({ state: "ok", lastEvaluatedAt: r.clock.now });
  });

  it("recommend to investigate an update that everyone already has and has nowhere to go back to", async () => {
    const r = await alerting(40);
    everyone(r);
    await r.call(`${r.base}/ota`, { method: "PUT", body: { enabled: false } });
    await r.tick();
    expect(r.queued()).toEqual(["investigate"]);
  });

  it("drop an answer about a rollout that changed meanwhile, and wait after a failure", async () => {
    let runs = 0;
    let fail = true;
    const here: { run?: (path: string) => Promise<{ status: number; body: Uint8Array<ArrayBuffer>; contentType: string }> } = {};
    const queries = {
      run: ({ url }: { url: string }) => {
        runs++;
        return here.run!(new URL(url).pathname);
      },
      close: () => {},
      workers: () => 0,
    } as unknown as NonNullable<Config["queries"]>;
    const r = await alerting(40, {}, { queries });
    const { createApp } = await import("../src/app.ts");
    const inside = createApp(r.db, {
      adminToken: ADMIN,
      publicUrl: "https://pulso.example.invalid",
      otaDir: r.otaDir,
      now: () => r.clock.now,
    });
    here.run = async (path) => {
      if (fail) throw new Error("The worker stopped");
      const answer = await inside.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });
      const body = new Uint8Array(await answer.arrayBuffer());
      r.db.prepare("UPDATE ota_rollouts SET revision = revision + 1").run();
      return { status: answer.status, body, contentType: "application/json" };
    };
    await expect(r.tick()).rejects.toThrow("The worker stopped");
    await r.tick();
    expect(runs).toBe(1);
    fail = false;
    r.clock.now += 16 * 60_000;
    await r.tick();
    expect(runs).toBe(2);
    expect(r.queued()).toEqual([]);
  });

  it("refuse issue trackers and unknown actions", async () => {
    const r = await alerting(0);
    expect(await r.add({ destinations: ["issues"] })).toMatchObject({ status: 400 });
    expect(await r.add({ minAction: "continue" })).toMatchObject({ status: 400 });
  });
});

describe("the text of a release alert", () => {
  const facts = {
    action: "pause",
    updateId: "u2",
    platform: "ios",
    channel: "production",
    runtimeVersion: "1.0.0",
    rolloutStatus: "active",
    percentage: 25,
    baselineId: "u1",
    metric: "crashes",
    verdict: "harm",
    item: null,
    percentile: null,
    unit: "share",
    baseline: 0.01,
    candidate: 0.05,
    difference: 0.04,
    low: 0.02,
    high: 0.06,
    baselineUsers: 4_000,
    candidateUsers: 1_000,
    otherSignals: 1,
    holds: "external_incident",
    incident: "Outage",
    rollbackTo: null,
    readUntil: 0,
  };

  it("gives the figure, its interval and what holds it back, in both languages", () => {
    expect(describeRelease("Shop", facts, "en")).toEqual({
      title: "[Shop] Pause this rollout",
      lines: [
        "iOS update u2 (production, runtime 1.0.0), offered to 25% of installations",
        "People with a crash: 5% against 1% in the earlier update (1,000 and 4,000 people)",
        "Difference: +4 points, between +2 points and +6 points",
        "1 more metric got worse",
        "An incident outside the app may explain it: Outage",
        "This is a difference, not its cause. Pulso changed nothing: the decision is yours.",
      ],
    });
    const spanish = describeRelease("Shop", facts, "es");
    expect(spanish.title).toBe("[Shop] Pausa esta distribución");
    expect(spanish.lines).toHaveLength(6);
    expect(spanish.lines[1]).toContain("Personas con un cierre: 5\u00a0% frente a 1\u00a0%");
  });

  it("tells a paused rollout to stay so, and names the update to go back to", () => {
    expect(describeRelease("Shop", { ...facts, rolloutStatus: "paused" }, "en").title).toBe("[Shop] Keep this rollout paused");
    const back = describeRelease(
      "Shop",
      { ...facts, action: "consider_rollback", holds: null, incident: null, rollbackTo: "u1" },
      "en",
    );
    expect(back.lines).toContain("Verified update to go back to: u1");
  });

  it("does not give a difference for an early sign", () => {
    const early = { ...facts, action: "investigate", verdict: "early_sign", difference: null, low: null, high: null };
    expect(describeRelease("Shop", early, "en").lines).toContain("Few people so far, but both ranges are already far apart");
  });
});
