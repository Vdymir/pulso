import { beforeEach, describe, expect, it } from "bun:test";
import { call, COMMIT, db, issueId, OTHER_COMMIT, UPDATE } from "./helpers/issue-diagnostic.ts";
import {
  BUILD,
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
  visit,
} from "./helpers/issue-verification.ts";

// Which telemetry counts as code with the fix. The moment when a report arrives never decides it.
const EMBEDDED = "0a0a0a0a-0000-4000-8000-000000000001";
const HOTFIX = "0b0b0b0b-0000-4000-8000-000000000002";
const kinds = async () => (await ios()).code.map((c) => [c.kind, c.appVersion, c.buildNumber, c.updateId, c.sessions, c.errors]);

describe("a version of a store", () => {
  beforeEach(async () => {
    await start();
    use({ ctx: NEW, from: 10, to: 1 });
  });

  it("does not take errors of old versions for errors of the fix, however late they come", async () => {
    use({ ctx: OLD, from: 10, to: 1, prefix: "old", people: 200, errors: 20 });
    // Reports that waited offline, from before and from after the fix.
    for (const at of [noon(12), noon(2), now]) fail(issueId(), at, OLD, { user_key: "offline" });
    const verdict = await ios();
    expect(verdict).toMatchObject({ state: "verified", errorsWithFix: 0, meanwhile: { errorDays: 200 } });
    expect(await kinds()).toEqual([
      ["fix", "2.4.1", "242", null, 2000, 0],
      ["before", "2.4.0", "241", null, 4800, 202],
    ]);
  });

  it("takes a crash of the process before by the version that crashed", async () => {
    // Collected at the next start, once the app was updated: the system says that 2.4.0 failed.
    fail(issueId(), now, OLD, { session_id: null });
    expect(await ios()).toMatchObject({ state: "verified", errorsWithFix: 0 });
    fail(issueId(), now, NEW, { session_id: null });
    expect(await ios()).toMatchObject({ state: "regressed", errorsWithFix: 1 });
  });

  it("shows what does not say its version as unknown, and does not verify through it", async () => {
    fail(issueId(), noon(2), { platform: "ios" });
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["unknown_errors"], errorsWithFix: 0 });
    expect((await kinds()).slice(0, 2)).toEqual([
      ["fix", "2.4.1", "242", null, 2000, 0],
      ["unknown", null, null, null, 0, 1],
    ]);
    // The same version without its build may be the fix.
    db.exec("DELETE FROM errors WHERE app_version IS NULL");
    fail(issueId(), noon(2), { platform: "ios", app_version: "2.4.1" });
    expect(await ios()).toMatchObject({ blockers: ["unknown_errors"] });
  });

  it("does not verify when too much of the telemetry does not say what ran", async () => {
    use({ ctx: { platform: "ios" }, from: 10, to: 1, prefix: "x", people: 30 });
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["low_coverage"] });
    // 100 of 2,100 is fewer than one in ten.
    db.exec("DELETE FROM events WHERE app_version IS NULL AND CAST(substr(user_key, 2) AS INTEGER) >= 10");
    expect(await ios()).toMatchObject({ state: "verified" });
  });

  it("leaves apart a later version that nobody linked to the fix", async () => {
    const later = { ...NEW, app_version: "2.5.0", build_number: "250" };
    use({ ctx: later, from: 4, to: 1, prefix: "later", errors: 20 });
    // It is neither proof against the fix nor of the days before.
    expect(await ios()).toMatchObject({ state: "verified", errorsWithFix: 0, before: { days: 2800 }, withFix: { days: 2000 } });
    expect((await kinds())[1]).toEqual(["later", "2.5.0", "250", null, 800, 80]);
    await register("shop-2.5.0", "9c2e41b".padEnd(40, "0"), [{ platform: "ios", appVersion: "2.5.0", buildNumber: "250" }]);
    await report({ declaredReleases: ["shop-2.5.0"] });
    // The exact commit decides, and what is only declared is shown next to it.
    expect(await ios()).toMatchObject({ state: "verified", basis: "commit", errorsWithFix: 0 });
    expect((await kinds())[1]!.slice(0, 2)).toEqual(["declared", "2.5.0"]);
  });

  it("joins several releases with the commit, and another binary with the same number is unknown", async () => {
    await register("shop-2.4.2", OTHER_COMMIT, [{ platform: "ios", appVersion: "2.4.2" }]);
    use({ ctx: { ...NEW, app_version: "2.4.2", build_number: "243" }, from: 5, to: 1, prefix: "z", people: 100 });
    expect(await ios()).toMatchObject({ state: "verified", withFix: { people: 300, days: 2500 } });
    await register("shop-other", COMMIT, [BUILD]);
    expect(await ios()).toMatchObject({ withFix: { people: 100, days: 500 } });
  });

  it("follows the people who already have a partial rollout", async () => {
    db.exec("DELETE FROM sessions WHERE app_version = '2.4.1'; DELETE FROM events WHERE app_version = '2.4.1'");
    // 5% for a week and then everybody. The checks begin with the 200th person.
    use({ ctx: NEW, from: 9, to: 4, people: 10 });
    use({ ctx: OLD, from: 9, to: 4, prefix: "old", errors: 20 });
    expect(await ios()).toMatchObject({ state: "insufficient", reasons: ["few_people"], withFix: { people: 10, days: 60 } });
    use({ ctx: NEW, from: 3, to: 1, people: 250 });
    const { state, plan, firstSeen, withFix } = await ios();
    expect([state, firstSeen, plan!.startedAt]).toEqual(["verified", noon(9), noon(3) + 2000]);
    // Also the days of use from before the checks began.
    expect(withFix).toMatchObject({ from: noon(9), days: 810 });
  });

  it("does not let one clock that is behind move the start by weeks", async () => {
    visit("skewed", noon(24), NEW);
    const { firstSeen, before, state } = await ios();
    // At most a day before it was registered.
    expect([state, firstSeen]).toEqual(["verified", noon(11) - HOUR]);
    expect(before!.days).toBeLessThan(2800);
  });
});

describe("what the app says of itself", () => {
  it("finds the release or the deployment that the app declares, without any version", async () => {
    await start({ registered: false });
    await register("shop-2.4.1", OTHER_COMMIT, [{ platform: "ios" }]);
    use({ ctx: { ...NEW, release_id: "shop-2.4.1" }, from: 10, to: 1, people: 100 });
    use({ ctx: { ...NEW, deployment_id: "prod-shop-2.4.1" }, from: 10, to: 1, people: 100, prefix: "d" });
    expect(await ios()).toMatchObject({ state: "verified", withFix: { people: 200 } });
  });

  it("believes the release over a version that is the same", async () => {
    await start();
    await register("shop-2.4.0", COMMIT, [{ platform: "ios", appVersion: "2.4.0" }]);
    use({ ctx: NEW, from: 10, to: 1 });
    fail(issueId(), now, { ...NEW, release_id: "shop-2.4.0" });
    expect(await ios()).toMatchObject({ state: "verified", errorsWithFix: 0 });
  });
});

describe("an OTA update", () => {
  const RUNTIME = { ...OLD, runtime_version: "7" };
  // iOS writes it in capitals.
  const UPDATED = { ...RUNTIME, update_id: UPDATE.toUpperCase() };
  const target = { platform: "ios", runtimeVersion: "7", updateId: UPDATE };

  it("tells the update apart from the same binary without it", async () => {
    await start({ registered: false });
    await register("ota-1", OTHER_COMMIT, [target]);
    use({ ctx: UPDATED, from: 10, to: 1 });
    fail(issueId(), now, RUNTIME);
    fail(issueId(), now, { ...RUNTIME, update_id: EMBEDDED });
    expect(await ios()).toMatchObject({ state: "verified", errorsWithFix: 0 });
    // A native crash that comes later says the version and not the update, so it may be either.
    fail(issueId(), now, OLD, { session_id: null });
    expect(await ios()).toMatchObject({ state: "improved", blockers: ["unknown_errors"] });
    fail(issueId(), now, UPDATED);
    expect(await ios()).toMatchObject({ errorsWithFix: 1 });
  });

  it("does not take a build with the fix for proof about the updates that replaced its code", async () => {
    await start();
    // expo-updates names the code inside the build with an ID too, which nobody registers.
    use({ ctx: { ...NEW, update_id: EMBEDDED }, from: 10, to: 1 });
    expect(await ios()).toMatchObject({ state: "verified", withFix: { days: 2000 } });
    visit("hotfix", noon(1), { ...NEW, update_id: HOTFIX });
    expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["not_seen"] });
    // Once the update is registered, it is known which one is inside.
    await register("ota-2", COMMIT, [{ platform: "ios", updateId: HOTFIX }]);
    expect(await ios()).toMatchObject({ state: "verified", withFix: { days: 2000 } });
  });
});

it("reads the registry of its own app only", async () => {
  await start({ registered: false });
  const { other } = await import("./helpers/issue-diagnostic.ts");
  const app = `/api/apps/${other.id}`;
  await call(`${app}/releases`, { method: "POST", body: { releaseId: "o", commitSha: OTHER_COMMIT } });
  const deployment = { deploymentId: "o", releaseId: "o", environment: "production", targets: [BUILD] };
  expect((await call(`${app}/deployments`, { method: "POST", body: deployment })).status).toBe(201);
  use({ ctx: NEW, from: 10, to: 1 });
  expect(await ios()).toMatchObject({ state: "not_observed", reasons: ["no_deployment"] });
});
