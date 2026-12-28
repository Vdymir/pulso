import { describe, expect, it } from "bun:test";
import { isoOf } from "./helpers/ota.ts";
import { FEW, DAY, HOUR, type Rollout, rollout } from "./helpers/release-recommendation.ts";

const of = (evidence: any[], metric: string) => evidence.find((e) => e.metric === metric);
const failing = (r: any) => r.rollback.checks.filter((x: any) => !x.ok).map((x: any) => x.check);
/** 120 people on each update, where some of them crash. */
const crowd = async (r: Rollout, crash: number, before = 0) => {
  await r.settings(FEW);
  await r.seen(r.stable, "a", 120, { crash: before });
  await r.seen(r.candidate, "b", 120, { crash });
};

describe("recommendations for OTA updates", () => {
  it("consider a rollback when crashes grow and the earlier update is verified, and change nothing", async () => {
    const r = await rollout();
    await crowd(r, 36);
    const before = r.otaState();
    const [found, ...others] = await r.list();
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      action: "consider_rollback",
      reasons: [{ code: "signal", metric: "crashes", verdict: "harm" }],
      holds: [],
      doubts: [],
      platform: "ios",
      baseline: { updateId: r.stable },
      candidate: { updateId: r.candidate },
      plan: { check: 11, checks: 56, over: false },
      update: { id: r.candidate, channel: "production", rollout: { status: "active", percentage: 50 } },
      rollback: { updateId: r.stable, verified: true },
      incidents: [],
      confidence: 0.95,
    });
    const [crashes] = of(found.evidence, "crashes").findings;
    expect(crashes).toMatchObject({ users: { baseline: 120, candidate: 120 } });
    expect(crashes.candidate.value).toBeGreaterThan(0.25);
    expect(crashes.difference.low).toBeGreaterThan(0.005);
    // Nothing was sent about it, which is not the same as nothing being wrong.
    expect(of(found.evidence, "startup").verdict).toBe("insufficient");
    expect(r.otaState()).toBe(before);
  });

  it("follow the thresholds of the app", async () => {
    const r = await rollout();
    await crowd(r, 3, 3);
    // So few people do not prove that crashes stay within half a point.
    expect((await r.list())[0]).toMatchObject({ action: "observe", reasons: [{ code: "not_proven", metric: "crashes" }] });
    await r.settings({ ...FEW, metrics: { crashes: { margin: 0.25 } } });
    expect((await r.list())[0]).toMatchObject({ action: "continue", reasons: [{ code: "within_margins" }] });
    await r.settings({ minUsers: 500, metrics: { crashes: { margin: 0.25 } } });
    expect((await r.list())[0]).toMatchObject({ action: "observe", doubts: ["few_users"] });
    await r.settings({ ...FEW, minHours: 100, metrics: { crashes: { margin: 0.25 } } });
    expect((await r.list())[0]).toMatchObject({ action: "observe", doubts: ["short_window"] });
  });

  it("do not take an app that never reported a crash for one without crashes", async () => {
    const r = await rollout();
    await crowd(r, 0);
    await r.settings({ ...FEW, metrics: { crashes: { margin: 0.25 } } });
    const [found] = await r.list();
    expect(found).toMatchObject({ action: "observe", reasons: [{ code: "not_proven", metric: "crashes" }] });
    expect(of(found.evidence, "crashes").findings[0].reason).toBe("no_data");
  });

  it("answer the same between two checks, whatever arrives", async () => {
    const r = await rollout();
    await crowd(r, 0);
    const first = await r.list();
    r.clock.now += 30 * 60_000;
    await r.seen(r.candidate, "late", 4, { crash: 4, ago: 1 });
    expect(await r.list()).toEqual(first);
    r.clock.now = first[0].plan.nextAt;
    expect((await r.list())[0].plan.check).toBe(12);
  });

  it("wait for the first check, and say when the period is over", async () => {
    const r = await rollout();
    r.publishedAgo(r.candidate, HOUR);
    expect((await r.list())[0]).toMatchObject({ action: "observe", doubts: ["too_soon"], sides: null });
    r.publishedAgo(r.candidate, 20 * DAY);
    expect((await r.list())[0].doubts).toContain("period_over");
    // A closed rollout is not looked at after its period.
    r.db.prepare("UPDATE ota_rollouts SET status = 'completed'").run();
    expect(await r.list()).toEqual([]);
  });

  it("have nothing to compare the first update with", async () => {
    const r = await rollout({ stable: false });
    await r.seen(r.candidate, "b", 120, { crash: 60 });
    const [found] = await r.list();
    expect(found).toMatchObject({ action: "observe", doubts: ["no_baseline"], baseline: null });
    expect(found.rollback).toEqual({ updateId: null, verified: false, checks: [{ check: "earlier_update", ok: false }] });
  });

  it("doubt an update that hardly anyone is seen running, or that is used much less", async () => {
    const r = await rollout();
    await r.settings({ ...FEW, metrics: { crashes: { margin: 0.4 } } });
    await r.seen(r.stable, "a", 900);
    await r.seen(r.candidate, "b", 100);
    expect((await r.list())[0]).toMatchObject({ action: "observe", doubts: ["low_adoption"] });

    const other = await rollout();
    await other.settings({ ...FEW, metrics: { crashes: { margin: 0.4 } } });
    await other.seen(other.stable, "a", 120, { sessions: 3 });
    await other.seen(other.candidate, "b", 120);
    expect((await other.list())[0]).toMatchObject({ action: "observe", doubts: ["less_exposure"] });
  });

  it("only pause while an incident outside the app may explain it", async () => {
    const r = await rollout();
    await crowd(r, 40);
    const incident = (over: object) =>
      r.call(`${r.base}/external-incidents`, {
        method: "POST",
        body: { title: "Payment outage", startedAt: r.start - 2 * DAY, endedAt: r.start - DAY, ...over },
      });
    await incident({ platform: "android" });
    await incident({ startedAt: r.start - 9 * DAY, endedAt: r.start - 8 * DAY });
    expect((await r.list())[0]).toMatchObject({ action: "consider_rollback", incidents: [] });
    await incident({});
    expect((await r.list())[0]).toMatchObject({
      action: "pause",
      holds: ["external_incident"],
      doubts: ["external_incident"],
      incidents: [{ title: "Payment outage" }],
    });
  });

  it("never offer an earlier update that could not be verified", async () => {
    const r = await rollout();
    await crowd(r, 40);
    const expectHeld = async (check: string) => {
      const [found] = await r.list();
      expect(found).toMatchObject({ action: "pause", holds: ["no_rollback"], rollback: { verified: false } });
      expect(failing(found)).toEqual([check]);
    };
    await r.call(`${r.base}/ota`, { method: "PUT", body: { enabled: false } });
    await expectHeld("updates_on");
    await r.call(`${r.base}/ota`, { method: "PUT", body: { enabled: true } });
    const year = 365 * DAY;
    r.clock.now += 11 * year;
    expect(failing((await r.list())[0])).toEqual(["certificate"]);
    r.clock.now -= 11 * year;
    for await (const file of new Bun.Glob("**/*").scan({ cwd: r.otaDir, absolute: true, dot: true }))
      await Bun.file(file).delete();
    await expectHeld("files");
  });

  it("only review the newest update of each audience, and no rollback", async () => {
    const r = await rollout();
    r.db.prepare("UPDATE ota_rollouts SET status = 'completed', percentage = 100").run();
    const next = await r.publish("next");
    const [found, ...others] = await r.list();
    expect(others).toEqual([]);
    expect(found).toMatchObject({ update: { id: next, rollout: null }, baseline: { updateId: r.candidate } });
    r.db.prepare("UPDATE ota_updates SET rollback_of = ? WHERE id = ?").run(r.stable, next);
    expect(await r.list()).toEqual([]);
  });
});

describe("a recommendation for two chosen releases", () => {
  const ask = (r: Rollout, body: object) => r.call(`${r.base}/release-recommendations`, { method: "POST", body });

  it("answers the same as the review of an update of Pulso", async () => {
    const r = await rollout();
    await crowd(r, 40);
    const [listed] = await r.list();
    const { status, body } = await ask(r, {
      platform: "ios",
      baseline: { updateId: r.stable },
      candidate: { updateId: r.candidate },
      segment: { channel: "production", runtimeVersion: "1.0.0" },
    });
    expect(status).toBe(200);
    expect(body).toEqual(listed);
  });

  it("needs the start of a version of a store, which Pulso can neither pause nor roll back", async () => {
    const r = await rollout();
    await r.settings(FEW);
    const versions = { platform: "ios", baseline: { appVersion: "1.0.0" }, candidate: { appVersion: "2.0.0" } };
    expect(await ask(r, versions)).toMatchObject({ status: 400, body: { detail: expect.stringContaining("since") } });
    const day = (ago: number) => isoOf(r.start - ago * DAY).slice(0, 10);
    expect((await ask(r, { ...versions, since: day(-3) })).body.detail).toContain("not started");
    const found = await ask(r, { ...versions, since: day(3) });
    expect(found).toMatchObject({ status: 200, body: { action: "observe", update: null, rollback: null } });
    expect(found.body.doubts).toContain("no_overlap");
  });

  it("refuses sides that are not apart and unknown fields", async () => {
    const r = await rollout();
    const sides = { platform: "ios", baseline: { appVersion: "1.0.0" }, since: "2026-01-01" };
    for (const body of [
      { ...sides, candidate: { appVersion: "1.0.0" } },
      { ...sides, candidate: { updateId: r.candidate } },
      { ...sides, candidate: { appVersion: "2.0.0" }, sinse: "x" },
    ])
      expect(await ask(r, body)).toMatchObject({ status: 400, body: { error: "Invalid release recommendation" } });
  });
});

describe("settings and incidents", () => {
  const entries = (r: Rollout) =>
    r.db
      .prepare(
        "SELECT action, target, details FROM audit_log WHERE action GLOB 'recommendation.*' OR action GLOB 'incident.*' ORDER BY rowid",
      )
      .all()
      .map((x: any) => ({ ...x, details: JSON.parse(x.details) }));

  it("keep what they were in the audit log", async () => {
    const r = await rollout();
    const path = `${r.base}/release-recommendations/settings`;
    expect((await r.call(path)).body).toMatchObject({
      evaluationDays: 14,
      minUsers: 200,
      metrics: { crashes: { margin: 0.005 } },
    });
    expect(await r.settings({ evaluationDays: 7 })).toMatchObject({ status: 200, body: { evaluationDays: 7, minUsers: 200 } });
    await r.settings({ evaluationDays: 7 });
    expect(entries(r)).toEqual([
      expect.objectContaining({
        action: "recommendation.settings",
        details: { before: { evaluationDays: 14 }, after: { evaluationDays: 7 } },
      }),
    ]);
    for (const wrong of [{ minUsers: 5 }, { typo: 1 }, { metrics: { crashes: { action: "cancel" } } }])
      expect((await r.settings(wrong)).status).toBe(400);
  });

  it("write down, edit and delete incidents", async () => {
    const r = await rollout();
    const path = `${r.base}/external-incidents`;
    const created = await r.call(path, { method: "POST", body: { title: "Outage", startedAt: 1_000 } });
    expect(created).toMatchObject({ status: 201, body: { title: "Outage", endedAt: null, platform: null } });
    const one = `${path}/${created.body.id}`;
    expect((await r.call(one, { method: "PUT", body: { title: "Outage", startedAt: 1_000, endedAt: 2_000 } })).body.endedAt).toBe(
      2_000,
    );
    expect((await r.call(one, { method: "PUT", body: { title: "Outage", startedAt: 1_000, endedAt: 500 } })).status).toBe(400);
    expect((await r.call(path)).body.incidents).toHaveLength(1);
    // Another app cannot reach it.
    const { id: other } = (await r.call("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    expect((await r.call(`/api/apps/${other}/external-incidents/${created.body.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await r.call(one, { method: "DELETE" })).status).toBe(204);
    expect((await r.call(path)).body.incidents).toEqual([]);
    expect(entries(r).map((x) => [x.action, x.target])).toEqual(
      ["create", "update", "delete"].map((x) => [`incident.${x}`, created.body.id]),
    );
  });

  it("need more than reading to change", async () => {
    const r = await rollout();
    const body = { name: "reader", scopes: ["read"], appIds: [r.appId] };
    const reader = (await r.call("/api/access/tokens", { method: "POST", body })).body.secret as string;
    const settings = `${r.base}/release-recommendations/settings`;
    const incidents = `${r.base}/external-incidents`;
    for (const path of [`${r.base}/release-recommendations`, settings, incidents]) {
      expect((await r.call(path, { token: reader })).status).toBe(200);
      expect((await r.call(path, { token: null })).status).toBe(401);
    }
    expect((await r.call(settings, { method: "PUT", body: {}, token: reader })).status).toBe(403);
    const incident = { title: "Outage", startedAt: 1_000 };
    expect((await r.call(incidents, { method: "POST", body: incident, token: reader })).status).toBe(403);
  });
});
