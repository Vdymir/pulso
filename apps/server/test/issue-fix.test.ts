import { beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import { ISSUE_FIX_SCHEMA } from "../src/issue-fix-table.ts";
import { type IssueFixAttempt, issueFixesSchema } from "../src/issue-fix-schemas.ts";
import {
  DAY,
  call,
  COMMIT,
  db,
  failure,
  issueId,
  other,
  OTHER_COMMIT,
  reset,
  send,
  shop,
  token,
} from "./helpers/issue-diagnostic.ts";
import { tempDir } from "./helpers/native.ts";

const LATER = "9c2e41b".padEnd(40, "0");
const PR = "https://example.invalid/shop/checkout/pull/412";
const hash = (c: string) => c.repeat(64);
const reproduction = {
  outcome: "reproduced",
  confirmed: true,
  commitSha: COMMIT,
  platform: "ios",
  diagnosticSha256: hash("a"),
  recordSha256: hash("b"),
};
const regression = {
  proven: true,
  affectedCommit: COMMIT,
  fixedCommit: OTHER_COMMIT,
  platform: "ios",
  testSha256: hash("c"),
  recordSha256: hash("d"),
};

const route = (issue = issueId(), app = shop) => `/api/apps/${app.id}/issues/${issue}/fixes`;
const report = (body: unknown, options: { id?: string; token?: string } = {}) =>
  call(`${route()}/${options.id ?? "pr-412"}`, { method: "PATCH", body, ...(options.token ? { token: options.token } : {}) });
const list = async () => {
  const { status, body } = await call(route());
  expect(status).toBe(200);
  expect(issueFixesSchema.parse(body)).toEqual(body);
  return body.fixes as IssueFixAttempt[];
};
const only = async () => {
  const fixes = await list();
  expect(fixes).toHaveLength(1);
  return fixes[0]!;
};
const release = (releaseId: string, commitSha: string) =>
  call(`/api/apps/${shop.id}/releases`, { method: "POST", body: { releaseId, commitSha } });
const deploy = (deploymentId: string, releaseId: string) =>
  call(`/api/apps/${shop.id}/deployments`, {
    method: "POST",
    body: { deploymentId, releaseId, environment: "production", targets: [{ platform: "ios" }, { platform: "android" }] },
  });
const issue = () => db.prepare("SELECT * FROM issues WHERE id = ?").get(issueId());
const audited = () =>
  (
    db
      .prepare("SELECT action, actor_name, app_id, target, details FROM audit_log WHERE action LIKE 'issue.fix.%' ORDER BY seq")
      .all() as {
      details: string;
    }[]
  ).map((row) => ({ ...row, details: JSON.parse(row.details) }));

beforeEach(async () => {
  await reset();
  await send([failure()]);
});

describe("reporting an attempt", () => {
  it("adds facts from several requests, and repeating one changes nothing", async () => {
    const first = await report({ affectedCommit: COMMIT, pullRequestUrl: PR });
    expect([first.status, first.body.revision]).toEqual([201, 1]);
    const ci = { status: "passed", commitSha: OTHER_COMMIT };
    const second = await report({ fixCommit: OTHER_COMMIT, ci });
    expect([second.status, second.body.revision]).toEqual([200, 2]);
    expect(await report({ affectedCommit: COMMIT, pullRequestUrl: PR })).toMatchObject({ status: 200, body: { revision: 2 } });

    const { reported, checked } = await only();
    expect(reported).toMatchObject({ pullRequestUrl: { value: PR }, fixCommit: { value: OTHER_COMMIT }, ci: { value: ci } });
    expect([reported.regression, reported.declaredReleases]).toEqual([null, null]);
    expect(checked).toEqual({
      affectedCommit: "unregistered",
      fixCommit: "unregistered",
      reproduction: "unknown",
      regression: "unknown",
      ci: "same_commit",
    });
    expect(audited()).toEqual([
      {
        action: "issue.fix.report",
        actor_name: "Owner",
        app_id: shop.id,
        target: issueId(),
        details: { fixId: "pr-412", revision: 1, created: true, reported: ["affectedCommit", "pullRequestUrl"], replaced: [] },
      },
      expect.objectContaining({
        details: { fixId: "pr-412", revision: 2, created: false, reported: ["fixCommit", "ci"], replaced: [] },
      }),
    ]);
  });

  it("replaces a value only for who read the current one", async () => {
    const [failed, passed] = ["failed", "passed"].map((status) => ({ ci: { status, commitSha: OTHER_COMMIT } }));
    await report(failed);
    const refused = await report(passed);
    expect(refused).toMatchObject({ status: 409, body: { conflicts: ["ci"], revision: 1 } });
    // Two people read revision 1. The second one to write must not overwrite the first.
    const answers = await Promise.all([
      report({ ...passed, revision: 1 }),
      report({ ci: { status: "passed", commitSha: LATER }, revision: 1 }),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    // Also for a fact that is new, because they decided it with what they had read.
    expect((await report({ pullRequestUrl: PR, revision: 1 })).status).toBe(409);
    // The same request again is not a conflict, even with the old revision.
    expect(await report({ ...passed, revision: 1 })).toMatchObject({ status: 200, body: { revision: 2 } });
    expect((await only()).reported.ci?.value.status).toBe("passed");
    expect((await report({ pullRequestUrl: PR, revision: 1 }, { id: "gone" })).status).toBe(409);
    expect(audited().map(({ details }) => details.replaced)).toEqual([[], ["ci"]]);
  });

  it("keeps what parallel jobs add at the same time, and several attempts of one issue", async () => {
    await Promise.all([
      report({ reproduction }),
      report({ regression }),
      report({ declaredReleases: ["b"] }),
      report({ declaredReleases: ["a", "b"] }),
      report({ pullRequestUrl: PR }, { id: "pr-500" }),
    ]);
    const fixes = await list();
    expect(fixes.map(({ fixId }) => fixId).sort()).toEqual(["pr-412", "pr-500"]);
    const { reported, revision } = fixes.find(({ fixId }) => fixId === "pr-412")!;
    expect([revision, reported.declaredReleases?.value]).toEqual([4, ["a", "b"]]);
    expect(reported.regression?.value).toEqual(regression as never);
    // With the revision, a list is replaced like any other value, which is how a wrong one is taken back.
    expect((await report({ declaredReleases: ["a"], revision })).body.reported.declaredReleases.value).toEqual(["a"]);
  });

  it("refuses what is not exact", async () => {
    const link = (pullRequestUrl: string) => ({ pullRequestUrl });
    const bodies = [
      ...["http://example.invalid/pull/1", "https://user:pw@example.invalid/pull/1", "https://@example.invalid/pull/1"].map(link),
      ...["javascript:alert(1)", "https://example.invalid/pull/1?token=x", "https://example.invalid/pull/1#x", "https://"].map(
        link,
      ),
      ...["https://example.invalid\\@evil.invalid/", "https://example.invalid/a b", "https://EXAMPLE.invalid/pull/1"].map(link),
      ...["https://example.invalid/../x", "https://exаmple.invalid/x", `https://example.invalid/${"x".repeat(300)}`, "//x/y"].map(
        link,
      ),
      { ci: { status: "passed", commitSha: COMMIT, url: "https://user@example.invalid/run" } },
      { repository: "https://" },
      ...["8f464cc", COMMIT.toUpperCase(), `${COMMIT}0`, ""].map((fixCommit) => ({ fixCommit })),
      { regression: { ...regression, testSha256: "abc" } },
      { regression: { ...regression, log: "secret" } },
      { reproduction: { ...reproduction, outcome: "blocked" } },
      { ci: { status: "passed" } },
      { ci: { status: "green", commitSha: COMMIT } },
      { declaredReleases: Array.from({ length: 21 }, (_, i) => `r${i}`) },
      { declaredDeployments: ["[email]"] },
      { fixCommit: null },
      { status: "resolved" },
      { revision: 1 },
      {},
      [],
      "text",
    ];
    for (const body of bodies) expect([body, (await report(body)).status]).toEqual([body, 400]);
    expect((await report({ fixCommit: COMMIT, affectedCommit: COMMIT })).status).toBe(409);
    for (const id of ["a%2Fb", "-x", "a%20b", "x".repeat(81), "%3Cscript%3E"])
      expect([id, (await report({ pullRequestUrl: PR }, { id })).status]).toEqual([id, 400]);
    expect((await report({ pullRequestUrl: `https://example.invalid/${"x".repeat(30_000)}` })).status).toBe(413);
    expect(await list()).toEqual([]);
    expect(audited()).toEqual([]);
  });

  it("stops at 20 attempts and 20 declarations", async () => {
    for (let i = 0; i < 20; i++) expect((await report({ pullRequestUrl: PR }, { id: `n${i}` })).status).toBe(201);
    expect((await report({ pullRequestUrl: PR }, { id: "n20" })).status).toBe(409);
    const ids = (from: number) => Array.from({ length: 15 }, (_, i) => `r${from + i}`);
    expect((await report({ declaredReleases: ids(0) }, { id: "n0" })).status).toBe(200);
    expect((await report({ declaredReleases: ids(15) }, { id: "n0" })).status).toBe(409);
    expect((await report({ declaredReleases: ids(5) }, { id: "n0" })).status).toBe(200);
  });
});

describe("what contains the fix", () => {
  it("links only the exact commit, whenever it is registered, and what somebody declared", async () => {
    await report({ affectedCommit: COMMIT, fixCommit: OTHER_COMMIT, reproduction, regression });
    expect((await only()).contains).toEqual({ releases: [], deployments: [], more: false });

    await release("shop-1", COMMIT);
    await release("shop-2", OTHER_COMMIT);
    await release("shop-3", LATER);
    await deploy("prod-1", "shop-1");
    await deploy("prod-2", "shop-2");
    await deploy("prod-3", "shop-3");
    const { checked, contains } = await only();
    expect(checked).toMatchObject({
      affectedCommit: "registered",
      fixCommit: "registered",
      reproduction: "same_commit",
      regression: "same_commit",
    });
    // Neither the release before nor the later one: Pulso does not know their history.
    expect(contains.releases.map((r) => [r.releaseId, r.basis])).toEqual([["shop-2", "commit"]]);
    expect(contains.deployments).toEqual([
      {
        deploymentId: "prod-2",
        basis: "commit",
        registered: true,
        commitSha: OTHER_COMMIT,
        releaseId: "shop-2",
        environment: "production",
        platforms: ["android", "ios"],
        registeredAt: expect.any(Number),
      },
    ]);

    await report({ declaredReleases: ["shop-3", "shop-9"], declaredDeployments: ["prod-9", "prod-2"] });
    const declared = (await only()).contains;
    expect(declared.releases.map((r) => [r.releaseId, r.basis, r.registered, r.commitSha])).toEqual([
      ["shop-3", "declared", true, LATER],
      ["shop-2", "commit", true, OTHER_COMMIT],
      ["shop-9", "declared", false, null],
    ]);
    expect(declared.deployments.map((d) => [d.deploymentId, d.basis, d.registered, d.releaseId])).toEqual([
      ["prod-3", "declared", true, "shop-3"],
      ["prod-2", "commit", true, "shop-2"],
      ["prod-9", "declared", false, null],
    ]);
  });

  it("says when the proof or CI ran on another commit than the one that was merged", async () => {
    await report({ affectedCommit: COMMIT, fixCommit: LATER, regression, ci: { status: "passed", commitSha: OTHER_COMMIT } });
    expect((await only()).checked).toMatchObject({ regression: "other_commit", ci: "other_commit" });
  });

  it("does not see the registry of another app, and says when there is more", async () => {
    await call(`/api/apps/${other.id}/releases`, { method: "POST", body: { releaseId: "o1", commitSha: OTHER_COMMIT } });
    await report({ fixCommit: OTHER_COMMIT, declaredReleases: ["o1"] });
    expect(await only()).toMatchObject({
      checked: { fixCommit: "unregistered" },
      contains: { releases: [{ releaseId: "o1", registered: false }] },
    });
    for (let i = 0; i < 21; i++) await release(`r${i}`, OTHER_COMMIT);
    const { contains } = await only();
    expect([contains.releases.length, contains.releases[0]?.releaseId, contains.more]).toEqual([21, "r20", true]);
  });
});

it("never changes the issue, nor how it reopens", async () => {
  const everything = { affectedCommit: COMMIT, fixCommit: OTHER_COMMIT, pullRequestUrl: PR, reproduction, regression };
  await release("shop-2", OTHER_COMMIT);
  await deploy("prod-2", "shop-2");
  const path = `/api/apps/${shop.id}/issues/${issueId()}`;
  for (const status of ["open", "ignored", "resolved"]) {
    await call(path, { method: "PATCH", body: { status } });
    const before = issue();
    await report({ ...everything, ci: { status: "passed", commitSha: OTHER_COMMIT } }, { id: status });
    await report({ declaredDeployments: ["prod-2"] }, { id: status });
    expect(issue()).toEqual(before);
  }
  await send([failure()]);
  expect(issue()).toMatchObject({ status: "regressed", count: 2 });
  await report({ pullRequestUrl: PR }, { id: "again" });
  expect(issue()).toMatchObject({ status: "regressed" });
  // The issue itself answers the same fields as before.
  expect(Object.keys((await call(path)).body)).not.toContain("fixes");
});

describe("who may report", () => {
  it("takes the write permission in the apps of the caller", async () => {
    const write = await token(["write"], [shop.id]);
    expect((await report({ pullRequestUrl: PR }, { token: write })).status).toBe(201);
    expect((await call(route(), { token: write })).status).toBe(200);
    for (const scope of ["read", "sourcemaps", "ota", "releases", "manage"]) {
      const secret = await token([scope], [shop.id]);
      expect([scope, (await report({ fixCommit: COMMIT }, { token: secret })).status]).toEqual([scope, 403]);
      expect([scope, (await call(route(), { token: secret })).status]).toEqual([scope, scope === "read" ? 200 : 403]);
    }
    for (const secret of [shop.publicKey, "pat_unknown", "x"])
      expect((await report({ fixCommit: COMMIT }, { token: secret })).status).toBe(401);

    const elsewhere = await token(["read", "write", "manage"], [other.id]);
    expect((await report({ fixCommit: COMMIT }, { token: elsewhere })).status).toBe(404);
    // Nor through an app that the token does reach.
    for (const method of ["GET", "PATCH", "DELETE"]) {
      const path = method === "GET" ? route(issueId(), other) : `${route(issueId(), other)}/pr-412`;
      const body = method === "PATCH" ? { body: { fixCommit: COMMIT } } : {};
      expect([method, (await call(path, { method, token: elsewhere, ...body })).status]).toEqual([method, 404]);
    }
    expect(
      (await call(`/api/apps/${shop.id}/issues/nope/fixes/a`, { method: "PATCH", body: { fixCommit: COMMIT } })).status,
    ).toBe(404);
    expect((await call(`/api/apps/${shop.id}/issues/nope/fixes`)).status).toBe(404);
    expect((await only()).revision).toBe(1);
  });

  it("lets only who manages the app delete an attempt", async () => {
    await report({ pullRequestUrl: PR });
    const remove = async (scope: string) =>
      (await call(`${route()}/pr-412`, { method: "DELETE", token: await token([scope], [shop.id]) })).status;
    expect(await remove("write")).toBe(403);
    expect(await remove("manage")).toBe(204);
    expect(await remove("manage")).toBe(404);
    expect(await list()).toEqual([]);
    expect(audited().at(-1)).toMatchObject({
      action: "issue.fix.delete",
      actor_name: "Agent",
      target: issueId(),
      details: { fixId: "pr-412", revision: 1, reported: ["pullRequestUrl"] },
    });
  });
});

describe("how long it is kept", () => {
  const stored = () => (db.prepare("SELECT COUNT(*) n FROM issue_fixes").get() as { n: number }).n;
  beforeEach(async () => {
    await report({ pullRequestUrl: PR });
    expect(stored()).toBe(1);
  });

  it("goes with the issue when retention removes it", async () => {
    db.prepare("UPDATE errors SET ts = ts - ?").run(40 * DAY);
    db.prepare("UPDATE issues SET last_seen = last_seen - ?").run(40 * DAY);
    const retention = { analyticsDays: null, errorsDays: 30, feedbackDays: null, screenshotDays: null, revenueDays: null };
    const saved = await call(`/api/apps/${shop.id}/privacy`, { method: "PUT", body: { scrub: true, scrubKeys: [], retention } });
    expect([saved.status, stored()]).toEqual([200, 0]);
  });
  it("goes with the issue when its only person is erased", async () => {
    const path = `/api/apps/${shop.id}/users/user-8841`;
    expect((await call(path, { method: "DELETE", body: { confirm: "user-8841" } })).status).toBe(204);
    expect(stored()).toBe(0);
  });
  it("goes with the app", async () => {
    expect((await call(`/api/apps/${shop.id}`, { method: "DELETE" })).status).toBe(204);
    expect(stored()).toBe(0);
  });
});

it("adds its table to a database of an earlier version without touching the rest", async () => {
  const path = `${await tempDir("fixes")}/pulso.db`;
  const old = openDb(path);
  old.exec("DROP TABLE issue_fixes");
  old.exec(`INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_a', 'x', 1);
    INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen) VALUES ('i', 'a', 'f', 'T', 'm', 1, 1)`);
  const before = old.prepare("SELECT * FROM issues").all();
  old.close();
  for (let i = 0; i < 2; i++) {
    const upgraded = openDb(path);
    expect(upgraded.prepare("SELECT * FROM issues").all()).toEqual(before);
    expect(upgraded.prepare("SELECT COUNT(*) n FROM issue_fixes").get()).toEqual({ n: i });
    if (i === 0) {
      upgraded.exec(
        "INSERT INTO issue_fixes (app_id, issue_id, id, revision, facts, created_at, updated_at) VALUES ('a', 'i', 'x', 1, '{}', 1, 1)",
      );
      upgraded.exec(ISSUE_FIX_SCHEMA);
    }
    upgraded.close();
  }
});
