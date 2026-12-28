import { beforeEach, describe, expect, it } from "bun:test";
import {
  COMMIT,
  OTHER_COMMIT,
  UPDATE,
  shop,
  other,
  at,
  call,
  send,
  ctx,
  failure,
  path,
  diagnostic,
  reset,
} from "./helpers/issue-diagnostic.ts";

beforeEach(reset);

describe("the commit of an occurrence", () => {
  const register = async (releaseId: string, commitSha: string, artifacts: unknown[] = []) =>
    expect(
      (await call(`/api/apps/${shop.id}/releases`, { method: "POST", body: { releaseId, commitSha, artifacts } })).status,
    ).toBe(201);
  const deploy = async (deploymentId: string, releaseId: string, target: Record<string, unknown> = {}) =>
    expect(
      (
        await call(`/api/apps/${shop.id}/deployments`, {
          method: "POST",
          body: { deploymentId, releaseId, environment: "production", targets: [{ platform: "ios", ...target }] },
        })
      ).status,
    ).toBe(201);
  const sourceFor = async (declared: Record<string, unknown>) => {
    await send([failure({ ctx: { ...ctx, ...declared } })]);
    return (await diagnostic()).facts.release.source;
  };

  beforeEach(async () => {
    await register("r1", COMMIT);
    await register("r2", OTHER_COMMIT);
    await deploy("d1", "r1", { updateId: UPDATE });
  });

  it.each([
    ["its release", { releaseId: "r1" }, ["releaseId"]],
    ["its deployment", { deploymentId: "d1", environment: "production" }, ["deploymentId"]],
    ["its update", { updateId: UPDATE }, ["updateId"]],
    ["all of them", { releaseId: "r1", deploymentId: "d1", updateId: UPDATE }, ["deploymentId", "releaseId", "updateId"]],
    ["the only one registered", { releaseId: "r1", deploymentId: "unknown" }, ["releaseId"]],
  ])("comes from %s", async (_name, declared, matchedBy) => {
    expect(await sourceFor(declared)).toMatchObject({ status: "resolved", commitSha: COMMIT, releaseId: "r1", matchedBy });
  });

  it.each([
    ["another release than its deployment", { releaseId: "r2", deploymentId: "d1" }, "conflict"],
    ["another release than its update", { releaseId: "r2", updateId: UPDATE }, "conflict"],
    ["another environment", { deploymentId: "d1", environment: "staging" }, "conflict"],
    ["nothing registered", { releaseId: "r9" }, "unregistered"],
    ["nothing", {}, "undeclared"],
  ])("is unknown when it says %s", async (_name, declared, status) => {
    expect(await sourceFor(declared)).toMatchObject({ status, commitSha: null, repository: null, releaseId: null });
  });

  it("is ambiguous when an update shipped in releases of two commits", async () => {
    await deploy("d2", "r2", { updateId: UPDATE });
    expect(await sourceFor({ updateId: UPDATE })).toMatchObject({ status: "ambiguous", commitSha: null });
  });

  it("is only an inference when just the build is known", async () => {
    await register("r3", COMMIT, [{ artifactId: "a".repeat(64), ...ctx }]);
    await send([failure()]);
    const guess = expect.objectContaining({ kind: "commit_of_build", value: COMMIT });
    const first = await diagnostic();
    expect(first.facts.release.source).toMatchObject({ status: "undeclared", commitSha: null });
    expect(first.inferences).toContainEqual(guess);
    // An update replaces the code of the binary, so its commit says nothing.
    await send([failure({ ts: at + 1, ctx: { ...ctx, updateId: "11111111-3b1a-4c5e-9a53-0d6f7f2b8a10" } })]);
    expect((await diagnostic()).inferences).not.toContainEqual(guess);
  });

  it("never comes from the registry of another app", async () => {
    await send([failure({ ctx: { ...ctx, releaseId: "r1" } })], undefined, other);
    const { body } = await call(path(other));
    expect(body.facts.release.source).toMatchObject({ status: "unregistered", commitSha: null });
  });
});
