import { beforeEach, expect, it } from "bun:test";
import {
  call as api,
  COMMIT,
  db,
  failure,
  issueId,
  other,
  OTHER_COMMIT,
  reset,
  send,
  server,
  shop,
  token,
} from "../../../apps/server/test/helpers/issue-diagnostic.ts";
import * as sim from "../../../apps/server/test/helpers/issue-verification.ts";
import { connect } from "./helpers.ts";

// The tools of fix attempts against the real server, in memory.
const PR = "https://example.invalid/shop/checkout/pull/412";
const open = async (scopes: string[]) => {
  const { call } = await connect({
    url: "https://pulso.example.com",
    apiToken: await token(scopes, [shop.id]),
    allowWrites: true,
    fetch: ((url: string, init: RequestInit) => server.request(url, init)) as unknown as typeof fetch,
  });
  return async (name: string, args: Record<string, unknown> = {}) => {
    const { result, text } = await call(name, { appId: shop.id, issueId: issueId(), ...args });
    return { isError: result.isError, text, body: result.isError ? null : JSON.parse(text) };
  };
};
const audited = () => db.prepare("SELECT actor_name, target FROM audit_log WHERE action = 'issue.fix.report'").all() as object[];
const attempt = { fixId: "pr-412", confirm: true };

let agent: Awaited<ReturnType<typeof open>>;
beforeEach(async () => {
  await reset();
  await send([failure()]);
  agent = await open(["read", "write"]);
});

it("links a fix, says where it is, and leaves the issue as it was", async () => {
  const issue = () => db.prepare("SELECT * FROM issues").all();
  const before = issue();
  await api(`/api/apps/${shop.id}/releases`, { method: "POST", body: { releaseId: "r2", commitSha: OTHER_COMMIT } });
  const linked = await agent("pulso_link_issue_fix", {
    ...attempt,
    ...{ affectedCommit: COMMIT, fixCommit: OTHER_COMMIT, pullRequestUrl: PR },
    ci: { status: "passed", commitSha: OTHER_COMMIT },
  });
  expect(linked.body).toMatchObject({ fixId: "pr-412", revision: 1, checked: { ci: "same_commit" } });
  await agent("pulso_declare_fix_release", { ...attempt, releaseIds: ["r3"], deploymentIds: ["d3"] });
  // The same call again is safe.
  expect((await agent("pulso_declare_fix_release", { ...attempt, releaseIds: ["r3"] })).body.revision).toBe(2);

  const { body } = await agent("pulso_issue_fixes");
  expect(body.fixes[0].contains.releases.map((r: any) => [r.releaseId, r.basis, r.registered])).toEqual([
    ["r2", "commit", true],
    ["r3", "declared", false],
  ]);
  expect(issue()).toEqual(before);
  expect(audited()).toEqual([
    { actor_name: "Agent", target: issueId() },
    { actor_name: "Agent", target: issueId() },
  ]);
});

it("says whether a fix worked, with its sample and the text of devices as data", async () => {
  await sim.start();
  sim.use({ ctx: sim.NEW, from: 10, to: 0 });
  const reader = await open(["read"]);
  const { body } = await reader("pulso_fix_verification", { fixId: sim.FIX });
  expect(body.trust.telemetry).toBe("untrusted");
  expect(body.platforms[0]).toMatchObject({ state: "verified", basis: "commit", withFix: { people: 200, errorDays: 0 } });

  expect((await reader("pulso_fix_verification", { fixId: "missing" })).text).toContain("HTTP 404");
  expect((await reader("pulso_fix_verification", { fixId: ".." })).isError).toBe(true);
  expect((await reader("pulso_fix_verification", { fixId: sim.FIX, appId: other.id })).text).toContain("HTTP 404");
});

it("replaces a value only with the revision that it read", async () => {
  const ci = (status: string) => ({ ci: { status, commitSha: OTHER_COMMIT } });
  await agent("pulso_link_issue_fix", { ...attempt, ...ci("failed") });
  const refused = await agent("pulso_link_issue_fix", { ...attempt, ...ci("passed") });
  expect(refused.text).toContain("HTTP 409");
  expect(refused.text).toContain("send its revision (1)");
  expect((await agent("pulso_link_issue_fix", { ...attempt, ...ci("passed"), revision: 1 })).body.revision).toBe(2);
});

it("refuses without confirm, the write scope, exact values or access to the app", async () => {
  const link = (args: object, using = agent) => using("pulso_link_issue_fix", { ...attempt, pullRequestUrl: PR, ...args });
  const refused = [
    await link({ confirm: undefined }),
    await link({ confirm: false }),
    await link({ fixId: "../../apps" }),
    await link({ fixId: ".." }),
    await link({ fixCommit: "8f464cc" }),
    await link({ pullRequestUrl: "javascript:alert(1)" }),
    await link({ pullRequestUrl: "https://user:pw@example.invalid/1" }),
    await link({ appId: other.id }),
    await agent("pulso_declare_fix_release", { ...attempt }),
  ];
  expect(refused.map(({ isError }) => isError)).toEqual(refused.map(() => true));
  const reader = await link({}, await open(["read"]));
  expect(reader.text).toContain("lacks the write scope");
  expect(audited()).toEqual([]);
});

it("answers with the newest attempts, and with any of them by its ID", async () => {
  for (let i = 0; i < 7; i++) await agent("pulso_link_issue_fix", { ...attempt, fixId: `n${i}`, pullRequestUrl: PR });
  const releaseIds = Array.from({ length: 8 }, (_, i) => `r${i}`);
  await agent("pulso_declare_fix_release", { ...attempt, fixId: "n0", releaseIds });
  const { body } = await agent("pulso_issue_fixes");
  expect([body.fixes.length, body.omittedFixIds]).toEqual([5, ["n1", "n0"]]);
  const one = (await agent("pulso_issue_fixes", { fixId: "n0" })).body.fixes;
  expect([one.length, one[0].contains.releases.length, one[0].contains.omitted]).toEqual([1, 5, 3]);
});
