import { beforeEach, describe, expect, it } from "bun:test";
import { call, COMMIT, DAY, db, issueId, OTHER_COMMIT, shop } from "./helpers/issue-diagnostic.ts";
import {
  BUILD,
  correct,
  fail,
  HOUR,
  ios,
  NEW,
  noon,
  now,
  OLD,
  register,
  report,
  start,
  use,
  verify,
  visit,
} from "./helpers/issue-verification.ts";

// What each state needs, with exact numbers. 2.4.0 has the error in 10% of the days of use of its checkout.
beforeEach(() => start());

describe("before there is anything to judge", () => {
  it("says what is missing: a deployment, somebody who runs it, or a way to tell", async () => {
    expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["not_seen"], basis: null, withFix: null });
    await start({ registered: false });
    expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["no_deployment"], errorsWithFix: 0 });
    // Registered without a version, build or update, and the app does not say its release.
    await register("shop-2.4.1", OTHER_COMMIT, [{ platform: "ios" }]);
    use({ ctx: NEW, from: 10, to: 9, people: 5 });
    expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["cannot_join"] });
    await start({ registered: false });
    await register("shop-2.4.1", OTHER_COMMIT, [{ platform: "android", appVersion: "2.4.1" }]);
    expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["no_deployment"] });
  });

  it("does not take a few people, or a few hours, for an answer", async () => {
    use({ ctx: NEW, from: 10, to: 1, people: 199 });
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["few_people"], plan: null, verifiedAt: null });
    visit("one-more", noon(1) + 60_000, NEW);
    // Now there are 200, so the checks begin then and not ten days ago.
    const { plan, withFix } = await ios();
    expect(plan).toMatchObject({ startedAt: noon(1) + 62_000, checks: 56, over: false });
    expect(withFix).toMatchObject({ people: 200, days: 1991, errorDays: 0 });
  });

  it("waits for the first check, and for a whole day", async () => {
    visit("first", now - 3 * HOUR, NEW);
    db.exec("BEGIN");
    for (let i = 0; i < 400; i++) visit(`u${i}`, now - 2 * HOUR, NEW);
    db.exec("COMMIT");
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["too_soon"], plan: { check: 0 } });
    db.exec(`UPDATE sessions SET started_at = started_at - ${8 * HOUR} WHERE app_version = '2.4.1'`);
    db.exec(`UPDATE events SET ts = ts - ${8 * HOUR} WHERE app_version = '2.4.1'`);
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["short_window"], plan: { check: 1 } });
  });
});

describe("verified", () => {
  it("needs exposure to the flow that would have had errors, and says how many", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const verdict = await ios();
    expect(verdict).toMatchObject({
      ...{ state: "verified", basis: "commit", exposure: "flow", reasons: [], blockers: [], errorsWithFix: 0 },
      flow: { kind: "screen", name: "Checkout", source: "found", precedes: 1 },
      before: { people: 200, days: 2800, errorDays: 280, rate: { value: 0.1, low: 0.082707, high: 0.120435 } },
      withFix: { people: 200, days: 2000, errorDays: 0, rate: { value: 0, low: 0, high: 0.005488 } },
      expected: { value: 200, low: 165.41, high: 240.87 },
      difference: { value: -0.1, low: -0.120435, high: -0.077218 },
      neededDays: null,
    });
    // The first check that comes a whole day after somebody ran it.
    expect(verdict.verifiedAt).toBe(noon(10) + 2000 + 24 * HOUR);
  });

  it("is not reached without errors when too few would have been expected", async () => {
    // One day of use in a hundred had it. 2 days of 200 people would have had 4, which chance can hide.
    await start({ errors: 2 });
    use({ ctx: NEW, from: 3, to: 2 });
    const verdict = await ios();
    expect(verdict).toMatchObject({
      ...{ state: "insufficient", reasons: ["little_exposure"], errorsWithFix: 0 },
      withFix: { days: 400, errorDays: 0 },
      expected: { value: 4 },
    });
    const needed = verdict.neededDays!;
    expect([needed > 1000, needed < 4000]).toEqual([true, true]);
    // With exactly that many days it is enough, and with one fewer it is not.
    const missing = needed - 400;
    const days = (n: number) => {
      db.exec("DELETE FROM sessions WHERE user_key LIKE 'more%'; DELETE FROM events WHERE user_key LIKE 'more%'; BEGIN");
      for (let i = 0; i < n; i++) visit(`more${i}`, noon(2) + 60_000, NEW);
      db.exec("COMMIT");
    };
    // Other people make the two sides share fewer, which only narrows the range.
    days(missing);
    expect((await ios()).state).toBe("verified");
    days(100);
    expect((await ios()).state).toBe("insufficient");
  });

  it("counts who reached the flow, and not everybody who used the version", async () => {
    use({ ctx: NEW, from: 10, to: 1, screen: null });
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["few_people"], withFix: { people: 0, days: 0 } });
    use({ ctx: NEW, from: 2, to: 2, people: 30 });
    expect(await ios()).toMatchObject({ withFix: { people: 30, days: 30 }, expected: { value: 3 } });
  });

  it("does not change between two checks, nor by asking again", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const { generatedAt: _, ...first } = await verify();
    const { generatedAt: __, ...second } = await verify();
    expect(second).toEqual(first);
    const { plan } = first.platforms[0]!;
    // Somebody reaches the checkout after the last check: that belongs to the next one.
    visit("late", plan!.readUntil + 60_000, NEW);
    expect((await ios()).withFix).toEqual(first.platforms[0]!.withFix);
  });

  it("shares the error among the platforms that are read together", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const alone = (await ios()).withFix!.rate!.high;
    use({ ctx: { ...OLD, platform: "android" }, from: 24, to: 11, errors: 20, prefix: "a" });
    const { platforms } = await verify();
    expect(platforms.map((p) => [p.platform, p.state, p.reasons])).toEqual([
      ["android", "not_observed", ["no_deployment"]],
      ["ios", "verified", []],
    ]);
    expect(platforms[1]!.withFix!.rate!.high).toBeGreaterThan(alone);
  });
});

describe("when it still happens with the fix", () => {
  it("persists when at least half of the errors are left, and improves when clearly fewer are", async () => {
    use({ ctx: NEW, from: 10, to: 1, errors: 20 });
    expect(await ios()).toMatchObject({
      ...{ state: "persists", errorsWithFix: 200, blockers: [], verifiedAt: null },
      withFix: { days: 2000, errorDays: 200 },
      difference: { value: 0 },
    });
    db.exec("DELETE FROM errors WHERE app_version = '2.4.1' AND CAST(substr(user_key, 2) AS INTEGER) % 10 > 0");
    expect(await ios()).toMatchObject({
      state: "improved",
      blockers: ["still_happens"],
      errorsWithFix: 20,
      withFix: { errorDays: 20, rate: { value: 0.01 } },
    });
  });

  it("does not conclude from a small drop that chance explains", async () => {
    await start({ errors: 4 });
    // 40 were expected and 18 came: fewer than half, and not clearly fewer.
    use({ ctx: NEW, from: 10, to: 1, errors: 2 });
    db.exec("DELETE FROM errors WHERE rowid IN (SELECT rowid FROM errors WHERE app_version = '2.4.1' LIMIT 2)");
    expect(await ios()).toMatchObject({
      state: "insufficient",
      reasons: ["unclear"],
      errorsWithFix: 18,
      expected: { value: 40 },
    });
  });

  it("says at once that it happened, also when there are too few people to conclude", async () => {
    use({ ctx: NEW, from: 2, to: 2, people: 10, errors: 1 });
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["few_people"], errorsWithFix: 1 });
  });

  it("is a regression only after a check verified it", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const { verifiedAt } = await ios();
    const at = noon(3);
    fail(issueId(), at, NEW, { user_key: "u1" });
    expect(await ios()).toMatchObject({ state: "regressed", verifiedAt, regressedAt: at, errorsWithFix: 1 });
    // Without waiting for the next check, and also from somebody nobody knows.
    db.exec("DELETE FROM errors WHERE app_version = '2.4.1'");
    fail(issueId(), now - 60_000, NEW);
    expect(await ios()).toMatchObject({ state: "regressed", regressedAt: now - 60_000 });
    // One that arrives late and happened before the check says that it was never fixed.
    db.exec("DELETE FROM errors WHERE app_version = '2.4.1'");
    fail(issueId(), noon(10) + HOUR, NEW, { user_key: "u1" });
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["still_happens"], verifiedAt: null, regressedAt: null });
  });
});

describe("the days before", () => {
  it("cannot be replaced once retention removed them", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    // The day that 20 days of retention cut in two, before or after its noon depending on the time of this run.
    for (const [table, at] of Object.entries({ errors: "ts", events: "ts", sessions: "started_at" }))
      db.prepare(`DELETE FROM ${table} WHERE ${at} BETWEEN ? AND ?`).run(noon(20) - DAY / 2, noon(20) + DAY / 2);
    const keep = async (errorsDays: number | null) => {
      const retention = { analyticsDays: null, errorsDays, feedbackDays: null, screenshotDays: null, revenueDays: null };
      const body = { scrub: true, scrubKeys: [], retention };
      expect((await call(`/api/apps/${shop.id}/privacy`, { method: "PUT", body })).status).toBe(200);
    };
    await keep(20);
    // Both sides of the rate are read from the same days, although only errors expired.
    expect(await ios()).toMatchObject({ state: "verified", before: { days: 1800, errorDays: 180 } });
    fail(issueId(), now, OLD);
    await keep(7);
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["baseline_expired"], before: { errorDays: 0 } });
  });

  it("must have the issue, and not only the error that opened it", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    db.prepare("UPDATE issues SET first_seen = ?").run(noon(12) + 5000);
    const { before } = await ios();
    // From right after the first error of that day: only the day 11 is left whole.
    expect(before).toMatchObject({ days: 200, errorDays: 20, from: noon(12) + 5001 });
    db.exec("DELETE FROM errors");
    fail(issueId(), now, OLD);
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["no_baseline"] });
  });

  it("says when the issue was too rare to notice that it stopped", async () => {
    db.exec("DELETE FROM errors WHERE rowid NOT IN (SELECT rowid FROM errors LIMIT 6)");
    use({ ctx: NEW, from: 10, to: 1 });
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["little_exposure"], expected: { value: 4.29 } });
    // Of the 6 errors, chance could have brought most of them, so it takes nine times the days of now.
    expect((await ios()).neededDays).toBe(18313);
  });

  it("explains the drop as well when the code without the fix also got better", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    use({ ctx: OLD, from: 10, to: 1, prefix: "old", errors: 20 });
    expect(await ios()).toMatchObject({ state: "verified", meanwhile: { people: 200, days: 2000, errorDays: 200 } });
    db.exec("DELETE FROM errors WHERE user_key LIKE 'old%'");
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["also_better_without_fix"], meanwhile: { errorDays: 0 } });
  });

  it("does not verify through an incident that somebody wrote down", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const incident = { title: "Payment provider down", startedAt: noon(15), endedAt: noon(14) };
    const added = await call(`/api/apps/${shop.id}/external-incidents`, { method: "POST", body: incident });
    expect(added.status).toBeLessThan(300);
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["external_incident"], incidents: [incident] });
  });
});

describe("the flow", () => {
  it("can be chosen, and then it must also come before the errors", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    const choose = async (kind: string, name: string, revision: number) => {
      const saved = await correct({ revision, flows: [{ platform: "ios", kind, name }] });
      expect([saved.status, saved.body.revision]).toEqual([200, revision + 1]);
      return ios();
    };
    expect(await choose("event", "app_opened", 0)).toMatchObject({
      state: "verified",
      flow: { kind: "event", name: "app_opened", source: "chosen", precedes: 1 },
    });
    expect(await choose("screen", "Settings", 1)).toMatchObject({
      ...{ state: "improved", blockers: ["general_exposure"], exposure: "general", flowProblem: "misses_errors" },
      flow: { name: "Settings", source: "chosen", precedes: 0 },
    });
    db.exec(`INSERT INTO perf (id, app_id, ts, name, value, unit, user_key, platform, app_version, build_number)
      SELECT 'p' || rowid, app_id, ts, 'checkout.pay', 1, 'ms', user_key, platform, app_version, build_number
      FROM events WHERE name = 'Checkout'`);
    expect(await choose("operation", "checkout.pay", 2)).toMatchObject({
      state: "verified",
      flow: { kind: "operation", precedes: 1 },
      withFix: { days: 2000 },
    });
  });

  it("is an event when no screen is common, and general when nothing is", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    db.exec("DELETE FROM events WHERE kind = 'screen'");
    // The names that autocapture uses everywhere say nothing about where the person was.
    expect(await ios()).toMatchObject({ flow: null, flowProblem: "nothing_in_common" });
    db.exec("UPDATE events SET name = 'cart_paid'");
    expect(await ios()).toMatchObject({ state: "verified", flow: { kind: "event", name: "cart_paid" } });
    db.exec("UPDATE events SET name = 'only_' || rowid");
    expect(await ios()).toMatchObject({
      ...{ state: "improved", blockers: ["general_exposure"], exposure: "general" },
      ...{ flow: null, flowProblem: "nothing_in_common", withFix: { days: 2000 } },
    });
  });

  it("is unknown for crashes that the system reports later without a person", async () => {
    use({ ctx: NEW, from: 10, to: 1 });
    db.exec("UPDATE errors SET user_key = NULL, session_id = NULL, device = json_object('model', rowid % 5)");
    const verdict = await ios();
    expect(verdict).toMatchObject({ state: "improved", blockers: ["general_exposure"], flowProblem: "errors_without_person" });
    // Repeated reports of one kind of device on one day are one: 5 kinds on 14 days, and not the 280 errors.
    expect(verdict.before).toMatchObject({ days: 2800, errorDays: 70 });
  });
});

it("says that the checks ended without an answer", async () => {
  await start({ errors: 2 });
  db.exec(`UPDATE sessions SET started_at = started_at - ${10 * DAY}; UPDATE events SET ts = ts - ${10 * DAY};
    UPDATE errors SET ts = ts - ${10 * DAY}; UPDATE releases SET created_at = created_at - ${10 * DAY};
    UPDATE deployments SET created_at = created_at - ${10 * DAY}`);
  use({ ctx: NEW, from: 20, to: 19 });
  expect(await ios()).toMatchObject({
    ...{ state: "insufficient", reasons: ["little_exposure", "period_over"] },
    plan: { check: 56, over: true, nextAt: null },
  });
});

it("never changes the issue, nor how it reopens", async () => {
  use({ ctx: NEW, from: 10, to: 1 });
  const path = `/api/apps/${shop.id}/issues/${issueId()}`;
  const issue = () => db.prepare("SELECT * FROM issues").all();
  for (const status of ["open", "resolved", "ignored"]) {
    await call(path, { method: "PATCH", body: { status } });
    const before = issue();
    expect((await ios()).state).toBe("verified");
    fail(issueId(), now, NEW);
    expect((await ios()).state).toBe("regressed");
    await correct({ revision: 0, dismissed: [] });
    expect(issue()).toEqual(before);
    db.exec("DELETE FROM errors WHERE app_version = '2.4.1'");
  }
});

it("has no limit on the commit of the attempt: a declared one is only somebody's word", async () => {
  await start({ registered: false });
  await register("later", "9c2e41b".padEnd(40, "0"), [BUILD]);
  use({ ctx: NEW, from: 10, to: 1 });
  // It has a later commit and a higher version, and that proves nothing.
  expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["no_deployment"] });
  await report({ declaredReleases: ["later"] });
  expect(await ios()).toMatchObject({ state: "improved", basis: "declared", blockers: ["declared_only"], verifiedAt: null });
  // An error after that is not a regression, because it was never verified.
  fail(issueId(), now, NEW);
  expect(await ios()).toMatchObject({ state: "improved", blockers: ["declared_only", "still_happens"], regressedAt: null });

  await start({ registered: false });
  await register("same", COMMIT, [BUILD]);
  await report({ declaredReleases: ["same"] });
  use({ ctx: NEW, from: 10, to: 1 });
  expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["affected_commit"] });
});
