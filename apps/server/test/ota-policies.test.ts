import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { parseDestinations } from "../src/alerts.ts";
import type { Config } from "../src/config.ts";
import { ADMIN } from "./helpers/ota.ts";
import { DAY, FEW, HOUR, rollout } from "./helpers/release-recommendation.ts";

const alertDestinations = parseDestinations(
  JSON.stringify([
    { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso", secret: "whsec_0123456789abcdef" },
  ]),
);
/** A rollout that began three days ago, with 120 people on each side. Nothing leaves the process. */
const guarded = async (crash = 40, config: Partial<Config> = {}) => {
  const sent: string[] = [];
  const alertFetch = async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(await (input instanceof Request ? input : new Request(String(input), init)).text());
    return new Response(null);
  };
  const r = await rollout({ alertDestinations, alertFetch, ...config });
  r.db.prepare("UPDATE ota_rollouts SET started_at = ?1, updated_at = ?1").run(r.start - 3 * DAY);
  await r.settings(FEW);
  await r.seen(r.stable, "a", 120);
  await r.seen(r.candidate, "b", 120, { crash });
  const path = `${r.base}/ota/policies`;
  const policies = async () => (await r.call(path)).body;
  const approve = async (over: object = {}, token = ADMIN) => {
    const { settingsId } = await policies();
    const body = { mode: "auto_pause", revision: 0, settingsId, ...over };
    return r.call(`${path}/production`, { method: "PUT", body, token });
  };
  const revoke = (token = ADMIN, channel = "production") => r.call(`${path}/${channel}`, { method: "DELETE", token });
  const decisions = async () => (await r.call(`${path}/decisions`)).body.decisions as any[];
  const tick = () => Effect.runPromise(r.app.otaAutomation.tick());
  const state = () => {
    const row = r.db.prepare("SELECT status, percentage, revision FROM ota_rollouts").get() as Record<string, unknown>;
    return { ...row };
  };
  const change = (body: object) => r.call(`${r.base}/ota/updates/${r.candidate}/rollout`, { method: "PUT", body });
  const audit = async (action: string) => (await r.call(`/api/audit?action=${action}`)).body.entries as any[];
  const tokenFor = async (scopes: string[]) =>
    (await r.call("/api/access/tokens", { method: "POST", body: { name: "CI", scopes, appIds: [r.appId] } })).body
      .secret as string;
  const nextCheck = () => (r.clock.now += 6 * HOUR);
  return { ...r, sent, path, policies, approve, revoke, decisions, tick, state, change, audit, tokenFor, nextCheck };
};
const ACTIVE = { status: "active", percentage: 50, revision: 1 };

describe("approving automatic pauses", () => {
  it("is off until somebody approves it, whatever the evidence says", async () => {
    const r = await guarded();
    const before = r.otaState();
    await r.tick();
    r.nextCheck();
    await r.tick();
    expect(r.otaState()).toBe(before);
    expect(await r.decisions()).toEqual([]);
    expect(await r.policies()).toMatchObject({
      policies: [],
      metrics: ["crashes", "errors", "startup", "purchases"],
      rollouts: [{ updateId: r.candidate, status: "active", percentage: 50, revision: 1, automation: "manual" }],
    });
  });

  it("keeps who approved and revoked, and repeats without changing anything", async () => {
    const r = await guarded();
    const first = await r.approve();
    expect(first).toMatchObject({
      status: 200,
      body: { channel: "production", mode: "auto_pause", inEffect: true, revision: 1, approvedAt: r.clock.now, revokedAt: null },
    });
    expect(await r.approve()).toEqual(first);
    expect((await r.policies()).rollouts[0].automation).toBe("armed");
    const revoked = await r.revoke();
    expect(revoked.body).toMatchObject({ mode: "manual", inEffect: false, revision: 2, revokedAt: r.clock.now });
    expect(await r.revoke()).toEqual(revoked);
    expect(await r.audit("ota.policy.approve")).toHaveLength(1);
    expect(await r.audit("ota.policy.revoke")).toMatchObject([
      { target: "production", details: { mode: "manual", revision: 2 } },
    ]);
    // The approval on another screen is from before the revocation, so it does not bring it back.
    expect((await r.approve()).status).toBe(409);
    expect((await r.approve({ revision: 2 })).body).toMatchObject({ inEffect: true, revision: 3, revokedAt: null });
    expect((await r.revoke(ADMIN, "beta")).status).toBe(404);
  });

  it("is for the thresholds that were seen, and stops counting when they change", async () => {
    const r = await guarded();
    expect((await r.approve({ settingsId: "0".repeat(16) })).status).toBe(409);
    await r.approve();
    await r.settings({ ...FEW, metrics: { crashes: { margin: 0.01 } } });
    expect(await r.policies()).toMatchObject({
      policies: [{ mode: "auto_pause", inEffect: false }],
      rollouts: [{ automation: "needs_approval" }],
    });
    await r.tick();
    expect(r.state()).toEqual(ACTIVE);
    expect((await r.approve({ revision: 1 })).body).toMatchObject({ inEffect: true, revision: 2 });
    await r.tick();
    expect(r.state().status).toBe("paused");
  });

  it("refuses anything but a pause, and thresholds that never lead to one", async () => {
    const r = await guarded();
    for (const over of [{ mode: "auto_rollback" }, { mode: "manual" }, { percentage: 100 }, { revision: -1 }])
      expect((await r.approve(over)).status).toBe(400);
    const investigate = { action: "investigate" };
    const metrics = { crashes: investigate, errors: investigate, startup: investigate, purchases: investigate };
    await r.settings({ ...FEW, metrics });
    expect((await r.approve()).status).toBe(409);
    expect((await r.policies()).policies).toEqual([]);
  });

  it("takes the permission to manage. Publishing is enough to revoke, and reading to see it", async () => {
    const r = await guarded();
    const [reader, writer, publisher, manager] = await Promise.all([["read"], ["write"], ["ota"], ["manage"]].map(r.tokenFor));
    for (const token of [reader!, writer!, publisher!]) expect((await r.approve({}, token)).status).toBe(403);
    expect((await r.approve({}, manager)).body).toMatchObject({ approvedBy: "CI" });
    for (const token of [reader!, writer!]) expect((await r.revoke(token)).status).toBe(403);
    for (const path of [r.path, `${r.path}/decisions`]) {
      expect((await r.call(path, { token: publisher! })).status).toBe(403);
      expect((await r.call(path, { token: reader! })).status).toBe(200);
    }
    expect((await r.revoke(publisher)).body).toMatchObject({ mode: "manual" });
  });
});

describe("an approved policy", () => {
  it("pauses a rollout with a proven regression once, and explains it", async () => {
    const r = await guarded();
    await r.approve();
    const updates = JSON.stringify(r.db.prepare("SELECT * FROM ota_updates ORDER BY id").all());
    await Promise.all([r.tick(), r.tick()]);
    expect(r.state()).toEqual({ status: "paused", percentage: 50, revision: 2 });
    // It publishes nothing: going back needs a signature that the server cannot make.
    expect(JSON.stringify(r.db.prepare("SELECT * FROM ota_updates ORDER BY id").all())).toBe(updates);
    const [decision, ...others] = await r.decisions();
    expect(others).toEqual([]);
    expect(decision).toMatchObject({
      updateId: r.candidate,
      channel: "production",
      platform: "ios",
      outcome: "paused",
      recommendation: "consider_rollback",
      reasons: ["regression"],
      facts: { metric: "crashes", verdict: "harm", baselineUsers: 120, candidateUsers: 120, rollbackTo: r.stable },
      check: 11,
      rolloutRevision: 1,
      policyRevision: 1,
      decidedAt: r.clock.now,
    });
    expect(await r.audit("ota.rollout")).toMatchObject([
      {
        action: "ota.rollout.auto_pause",
        actor: null,
        target: r.candidate,
        details: { channel: "production", percentage: 50, metric: "crashes", policyRevision: 1 },
      },
    ]);
    expect((await r.policies()).rollouts[0].automation).toBe("already_paused");
  });

  it("leaves the update to whoever resumes it", async () => {
    const r = await guarded();
    await r.approve();
    await r.tick();
    expect((await r.change({ revision: 2, status: "active" })).status).toBe(200);
    r.nextCheck();
    r.nextCheck();
    await r.tick();
    expect(r.state()).toEqual({ status: "active", percentage: 50, revision: 3 });
    // Not even with a new approval.
    await r.revoke();
    await r.approve({ revision: 2 });
    await r.tick();
    expect(r.state().status).toBe("active");
    expect(await r.decisions()).toHaveLength(1);
  });

  it("waits for a check that has read something after the last change of the rollout", async () => {
    const r = await guarded();
    await r.approve();
    await r.change({ revision: 1, percentage: 60 });
    await r.tick();
    expect(await r.decisions()).toEqual([]);
    r.nextCheck();
    await r.tick();
    expect(r.state()).toEqual({ status: "paused", percentage: 60, revision: 3 });
  });

  it("does nothing without a regression, and says why once for each check", async () => {
    const r = await guarded(0);
    await r.approve();
    await r.tick();
    await r.tick();
    expect(await r.decisions()).toMatchObject([{ outcome: "kept", recommendation: "observe", reasons: ["not_recommended"] }]);
    r.nextCheck();
    await r.tick();
    expect((await r.decisions()).map((x) => x.check)).toEqual([12, 11]);
    expect(r.state()).toEqual(ACTIVE);
    expect(await r.audit("ota.rollout")).toEqual([]);
  });

  it("leaves it to people while something outside the app may explain the difference", async () => {
    const r = await guarded();
    await r.approve();
    await r.call(`${r.base}/external-incidents`, { method: "POST", body: { title: "Outage", startedAt: r.start - 2 * DAY } });
    await r.tick();
    expect(await r.decisions()).toMatchObject([{ outcome: "kept", recommendation: "pause", reasons: ["external_incident"] }]);
    expect(r.state()).toEqual(ACTIVE);
  });

  it("only acts in its channel, on an active rollout and while its evaluation lasts", async () => {
    const other = await guarded();
    const { settingsId } = await other.policies();
    await other.call(`${other.path}/beta`, { method: "PUT", body: { mode: "auto_pause", revision: 0, settingsId } });
    await other.tick();
    expect(other.state()).toEqual(ACTIVE);

    const paused = await guarded();
    await paused.approve();
    await paused.change({ revision: 1, status: "paused" });
    await paused.tick();
    expect((await paused.policies()).rollouts[0].automation).toBe("not_active");
    expect(await paused.decisions()).toEqual([]);

    const old = await guarded();
    await old.approve();
    old.publishedAgo(old.candidate, 20 * DAY);
    await old.tick();
    expect((await old.policies()).rollouts[0].automation).toBe("not_evaluated");
    expect(old.state()).toEqual(ACTIVE);
  });
});

describe("a report that is out of date", () => {
  /** Runs `meanwhile` after the report was made and before Pulso decides on it. */
  const racing = async (meanwhile: (r: Awaited<ReturnType<typeof guarded>>) => unknown) => {
    const here: { run?: (path: string) => Promise<unknown>; runs: number } = { runs: 0 };
    const queries = { run: ({ url }: { url: string }) => here.run!(new URL(url).pathname) } as unknown as NonNullable<
      Config["queries"]
    >;
    const r = await guarded(40, { queries });
    const { createApp } = await import("../src/app.ts");
    const inside = createApp(r.db, {
      adminToken: ADMIN,
      publicUrl: "https://pulso.example.invalid",
      otaDir: r.otaDir,
      now: () => r.clock.now,
    });
    await r.approve();
    here.run = async (path) => {
      here.runs++;
      const answer = await inside.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });
      const body = new Uint8Array(await answer.arrayBuffer());
      if (here.runs === 1) await meanwhile(r);
      return { status: answer.status, headers: {}, body };
    };
    return { ...r, here };
  };

  it("never pauses after a revocation, a change of the rollout or of the thresholds, or a newer check", async () => {
    const cases: [string, Parameters<typeof racing>[0]][] = [
      ["revoked", (r) => r.revoke()],
      ["raised", (r) => r.change({ revision: 1, percentage: 60 })],
      ["cancelled", (r) => r.change({ revision: 1, status: "cancelled" })],
      ["thresholds", (r) => r.settings({ ...FEW, minHours: 48 })],
      ["next check", (r) => r.nextCheck()],
    ];
    for (const [name, meanwhile] of cases) {
      const r = await racing(meanwhile);
      await r.tick();
      expect([name, r.state().status]).toEqual([name, name === "cancelled" ? "cancelled" : "active"]);
      expect([name, await r.decisions()]).toEqual([name, []]);
    }
    const r = await racing((x) => x.nextCheck());
    await r.tick();
    await r.tick();
    expect(r.here.runs).toBe(2);
    expect(r.state().status).toBe("paused");
  });

  it("changes nothing when the report fails, and tries again later", async () => {
    const r = await racing(() => {
      throw new Error("The worker stopped");
    });
    await expect(r.tick()).rejects.toThrow("The worker stopped");
    await r.tick();
    expect(r.here.runs).toBe(1);
    expect(r.state()).toEqual(ACTIVE);
    r.clock.now += 16 * 60_000;
    await r.tick();
    expect(r.state().status).toBe("paused");
  });
});

it("tells the release alerts of an automatic pause once, instead of recommending it", async () => {
  const r = await guarded();
  await r.call(`${r.base}/alerts`, {
    method: "POST",
    body: { name: "Rollouts", kind: "release", destinations: ["hook"], minAction: "consider_rollback" },
  });
  await r.approve();
  const both = async () => {
    await r.tick();
    await Effect.runPromise(r.app.releaseAlerts.tick());
    await Effect.runPromise(r.app.alerts.dispatch());
  };
  await both();
  r.nextCheck();
  await both();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toContain("Pulso paused this rollout");
  expect(r.sent[0]).toContain("The policy of the channel allows this pause");
  expect(r.sent[0]).not.toContain("Pulso changed nothing");
});
