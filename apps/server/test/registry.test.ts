import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.ts";
import { shortId } from "../src/util.ts";
import { makeSigner, otaServer, type OtaServer, type Signer } from "./helpers/ota.ts";

const COMMIT = "8f464ccac3c332167104310e84ac399df933edea";
const OTHER_COMMIT = "1260a06".padEnd(40, "0");
const IPA = "a".repeat(64);
const AAB = "b".repeat(64);
const UPDATE = "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10";
const ipa = { artifactId: IPA, platform: "ios", appVersion: "2.4.0", buildNumber: "241" };
const aab = { artifactId: AAB, platform: "android", appVersion: "2.4.0", buildNumber: "87" };
const RELEASE = { releaseId: "checkout-2.4.0", commitSha: COMMIT, repository: "https://example.invalid/shop" };
const DEPLOYMENT = { deploymentId: "run-7-1", releaseId: "checkout-2.4.0", environment: "production" };

let signer: Signer;
let server: OtaServer;
let appId: string;
let other: string;
beforeAll(async () => {
  signer = await makeSigner();
});
beforeEach(async () => {
  server = await otaServer();
  [appId, other] = [await server.createOtaApp(signer, "Shop"), await server.createOtaApp(signer, "Other")];
});

const base = (path: string, app = appId) => `/api/apps/${app}/${path}`;
const post = (path: string, body: unknown, options: { app?: string; token?: string | null } = {}) =>
  server.call(base(path, options.app), {
    method: "POST",
    body,
    ...(options.token === undefined ? {} : { token: options.token }),
  });
const get = async (path: string) => (await server.call(base(path))).body;
const release = (over: Record<string, unknown> = {}) => post("releases", { ...RELEASE, ...over });
const deploy = (targets: unknown[], over: Record<string, unknown> = {}) =>
  post("deployments", { ...DEPLOYMENT, targets, ...over });
const secretFor = async (scopes: string[], appIds: string[] | null) =>
  (await server.call("/api/access/tokens", { method: "POST", body: { name: "CI", scopes, appIds } })).body.secret as string;
const audited = async (action: string) =>
  ((await server.call(`/api/audit?action=${action}&appId=${appId}`)).body.entries as any[]).map(({ target, details }) => ({
    target,
    details,
  }));

describe("releases", () => {
  it("registers a commit and its files once, however often CI repeats the request", async () => {
    const first = await release({ artifacts: [ipa] });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ ...RELEASE, artifacts: [{ ...ipa, runtimeVersion: null }] });
    server.clock.now += 60_000;
    expect(await release({ artifacts: [ipa] })).toEqual({ status: 200, body: first.body });
    expect(await get("releases/checkout-2.4.0")).toEqual(first.body);
    expect(await audited("release")).toEqual([
      { target: "checkout-2.4.0", details: { commitSha: COMMIT, repository: RELEASE.repository, artifacts: [IPA] } },
    ]);
  });

  it("lets each build job add its own file", async () => {
    await release({ artifacts: [ipa] });
    const second = await release({ artifacts: [aab] });
    expect(second.status).toBe(201);
    expect(second.body.artifacts).toMatchObject([ipa, aab]);
    expect((await audited("release"))[0]?.details.artifacts).toEqual([AAB]);
  });

  it.each([
    ["another commit", { commitSha: OTHER_COMMIT }, ["commitSha"]],
    ["no repository", { repository: undefined }, ["repository"]],
    ["another build of the same file", { artifacts: [aab, { ...ipa, buildNumber: "242" }] }, ["artifacts.1.buildNumber"]],
    ["less about the same file", { artifacts: [{ artifactId: IPA }] }, ["platform", "appVersion", "buildNumber"]],
  ])("refuses %s and stores nothing of that request", async (_name, over, conflicts) => {
    const { body: before } = await release({ artifacts: [ipa] });
    const { status, body } = await release(over);
    expect(status).toBe(409);
    expect(body.conflicts).toEqual(
      conflicts.map((c) => (/^(platform|appVersion|buildNumber)$/.test(c) ? `artifacts.0.${c}` : c)),
    );
    expect(await get("releases/checkout-2.4.0")).toEqual(before);
    expect(await audited("release")).toHaveLength(1);
  });

  it("knows a file by its hash in every release that ships it", async () => {
    await release({ artifacts: [ipa] });
    const conflict = await release({ releaseId: "checkout-2.4.1", artifacts: [{ ...ipa, appVersion: "2.4.1" }] });
    expect(conflict.body.conflicts).toEqual(["artifacts.0.appVersion"]);
    // The release of the refused request must not stay behind without its file.
    expect((await server.call(base("releases/checkout-2.4.1"))).status).toBe(404);
    await release({ releaseId: "checkout-2.4.1", commitSha: OTHER_COMMIT, artifacts: [ipa] });
    const found = await get(`releases?artifactId=${IPA}`);
    expect(found.releases.map((r: any) => r.commitSha)).toEqual([OTHER_COMMIT, COMMIT]);
  });

  it.each([
    ["a short commit", { commitSha: "8f464cc" }],
    ["credentials in the repository", { repository: "https://user:secret@example.invalid/shop" }],
    ["a token in the repository", { repository: "https://example.invalid/shop?token=secret" }],
    ["an ID that events cannot carry", { releaseId: "[email]" }],
    ["an ID over the limit", { releaseId: "x".repeat(81) }],
    ["a misspelled field", { commit: COMMIT }],
    ["the same file twice", { artifacts: [ipa, ipa] }],
  ])("rejects %s", async (_name, over) => {
    expect((await release(over)).status).toBe(400);
    expect((await get("releases")).releases).toEqual([]);
  });

  it("accepts IDs with slashes, spaces and percent signs, which paths carry encoded", async () => {
    for (const releaseId of ["@shop/web@2.4.0", "release 100% ready"]) {
      expect((await release({ releaseId: ` ${releaseId} ` })).status).toBe(201);
      expect((await get(`releases/${encodeURIComponent(releaseId)}`)).releaseId).toBe(releaseId);
    }
  });
});

describe("deployments", () => {
  beforeEach(async () => {
    await release({ artifacts: [ipa, aab] });
  });

  it("describes a target by its registered file, and answers with the commit", async () => {
    const { status, body } = await deploy([{ platform: "ios", artifactId: IPA }]);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      ...DEPLOYMENT,
      commitSha: COMMIT,
      repository: RELEASE.repository,
      targets: [{ ...ipa, runtimeVersion: null, channel: null, updateId: null }],
    });
    // The same facts spelled out are the same deployment.
    expect(await deploy([ipa])).toEqual({ status: 200, body });
    expect(await get("deployments/run-7-1")).toEqual(body);
    expect(await audited("deployment")).toEqual([
      { target: "run-7-1", details: { releaseId: "checkout-2.4.0", environment: "production", platforms: ["ios"] } },
    ]);
  });

  it("lets the jobs of one run add their platforms", async () => {
    await deploy([ipa]);
    const { status, body } = await deploy([ipa, aab]);
    expect(status).toBe(201);
    expect(body.targets).toMatchObject([ipa, aab]);
    expect((await audited("deployment"))[0]?.details.platforms).toEqual(["android"]);
  });

  it("refuses another release, environment or content under the same ID", async () => {
    const { body: before } = await deploy([ipa]);
    await release({ releaseId: "checkout-2.5.0" });
    for (const [targets, over, conflicts] of [
      [[ipa], { releaseId: "checkout-2.5.0" }, ["releaseId"]],
      [[ipa], { environment: "Production" }, ["environment"]],
      [[aab, { ...ipa, channel: "production" }], {}, ["targets.1.channel"]],
    ] as const)
      expect(await deploy([...targets], over)).toMatchObject({ status: 409, body: { conflicts } });
    expect(await get("deployments/run-7-1")).toEqual(before);
  });

  it("refuses what the registry cannot back up", async () => {
    expect((await deploy([ipa], { releaseId: "unknown" })).status).toBe(409);
    await release({ releaseId: "checkout-2.5.0" });
    // The file exists, but in another release.
    expect((await deploy([ipa], { releaseId: "checkout-2.5.0" })).status).toBe(409);
    expect((await deploy([{ ...ipa, buildNumber: "999" }])).body.conflicts).toEqual(["targets.0.buildNumber"]);
    expect((await deploy([{ ...ipa, platform: "android" }])).body.conflicts).toEqual(["targets.0.platform"]);
    expect((await deploy([ipa, ipa])).status).toBe(400);
    expect((await get("deployments")).deployments).toEqual([]);
  });

  it("keeps what was not declared as unknown", async () => {
    const { body } = await deploy([{ platform: "web", channel: "production" }]);
    expect(body.targets).toEqual([
      expect.objectContaining({ artifactId: null, appVersion: null, buildNumber: null, runtimeVersion: null, updateId: null }),
    ]);
  });

  it("finds the deployments of an event's context, and all of them when it is ambiguous", async () => {
    await deploy([ipa, aab], { deploymentId: "beta", environment: "staging" });
    await deploy([ipa, aab], { deploymentId: "store" });
    await deploy([{ platform: "ios", runtimeVersion: "2.4.0", channel: "production", updateId: UPDATE }], {
      deploymentId: "ota",
    });
    const ids = async (query: string) =>
      ((await get(`deployments?${query}`)).deployments as any[]).map((d) => d.deploymentId as string);
    expect(await ids(`updateId=${UPDATE}`)).toEqual(["ota"]);
    expect(await ids("platform=ios&appVersion=2.4.0&buildNumber=241")).toEqual(["store", "beta"]);
    expect(await ids("environment=staging&releaseId=checkout-2.4.0")).toEqual(["beta"]);
    expect(await ids(`artifactId=${AAB}&before=3&limit=1`)).toEqual(["store"]);
    // Both values exist in each deployment, but on different platforms.
    expect(await ids("platform=android&buildNumber=241")).toEqual([]);
  });

  it("pages, and refuses filters that are unknown or empty instead of ignoring them", async () => {
    for (const id of ["one", "two", "three"]) await deploy([ipa], { deploymentId: id });
    const first = await get("deployments?limit=2");
    expect(first.deployments.map((d: any) => d.deploymentId)).toEqual(["three", "two"]);
    const second = await get(`deployments?limit=2&before=${first.next}`);
    expect(second).toMatchObject({ deployments: [{ deploymentId: "one" }], next: null });
    for (const path of ["deployments?updateID=x", "deployments?updateId=", "releases?commitSha=", "releases?limit=0"])
      expect((await server.call(base(path))).status).toBe(400);
  });
});

it("checks an update against the ones that Pulso serves, and leaves OTA delivery alone", async () => {
  await release();
  const updateId = await server.release(appId, signer, "bundle");
  const target = { platform: "ios", runtimeVersion: "1.0.0", channel: "production", updateId };
  const wrong = await deploy([{ ...target, runtimeVersion: "2.0.0", channel: "preview" }]);
  expect(wrong).toMatchObject({ status: 409, body: { conflicts: ["targets.0.runtimeVersion", "targets.0.channel"] } });
  expect((await deploy([target])).status).toBe(201);
  // An update of another service, or one that is not published yet.
  expect((await deploy([{ ...target, updateId: UPDATE }], { deploymentId: "elsewhere" })).status).toBe(201);
  expect(await server.idFor(appId)).toBe(updateId);
});

describe("access", () => {
  it("lets a releases token register and read its own apps, and nothing else", async () => {
    const token = await secretFor(["releases"], [appId]);
    expect((await post("releases", { ...RELEASE, artifacts: [ipa] }, { token })).status).toBe(201);
    expect((await post("deployments", { ...DEPLOYMENT, targets: [ipa] }, { token })).status).toBe(201);
    for (const path of ["releases", "releases/checkout-2.4.0", "deployments", "deployments/run-7-1"])
      expect((await server.call(base(path), { token })).status).toBe(200);
    expect((await post("releases", RELEASE, { app: other, token })).status).toBe(404);
    expect((await server.call(base("releases", other), { token })).status).toBe(404);
    for (const path of ["overview", "issues", "ota"]) expect((await server.call(base(path), { token })).status).toBe(403);
    for (const path of ["deployments/run-7-1", "releases/checkout-2.4.0"])
      expect((await server.call(base(path), { method: "DELETE", token })).status).toBe(403);
  });

  it("keeps everyone else from registering", async () => {
    const attempts = [
      [null, 401],
      [await secretFor(["read", "write", "sourcemaps", "ota"], [appId]), 403],
      [await secretFor(["manage"], [other]), 404],
      [await secretFor(["manage"], [appId]), 201],
    ] as const;
    for (const [token, status] of attempts) expect((await post("releases", RELEASE, { token })).status).toBe(status);
    const reader = await secretFor(["read"], [appId]);
    expect((await server.call(base("releases"), { token: reader })).status).toBe(200);
  });

  it("only creates releases tokens for chosen apps", async () => {
    for (const appIds of [null, []]) {
      const body = { name: "CI", scopes: ["releases"], appIds };
      expect((await server.call("/api/access/tokens", { method: "POST", body })).status).toBe(400);
    }
  });
});

it("keeps apps apart, also when they use the same IDs", async () => {
  await release({ artifacts: [ipa] });
  await deploy([ipa]);
  expect((await server.call(base("releases/checkout-2.4.0", other))).status).toBe(404);
  // Neither the release nor the file of the first app backs up the second one.
  expect((await post("deployments", { ...DEPLOYMENT, targets: [{ platform: "ios" }] }, { app: other })).status).toBe(409);
  const theirs = { ...RELEASE, commitSha: OTHER_COMMIT, artifacts: [{ ...ipa, buildNumber: "1" }] };
  expect((await post("releases", theirs, { app: other })).status).toBe(201);
  expect((await post("deployments", { ...DEPLOYMENT, targets: [{ platform: "ios" }] }, { app: other })).status).toBe(201);
  expect(await get("releases/checkout-2.4.0")).toMatchObject({ commitSha: COMMIT, artifacts: [ipa] });

  expect((await server.call(`/api/apps/${appId}`, { method: "DELETE", body: { confirm: "Shop" } })).status).toBeLessThan(300);
  for (const table of ["releases", "artifacts", "release_artifacts", "deployments", "deployment_targets"])
    expect(server.db.prepare(`SELECT DISTINCT app_id FROM ${table}`).all()).toEqual([{ app_id: other }]);
});

it("deletes a mistake, deployments first, and keeps it in the audit log", async () => {
  await release({ artifacts: [ipa, aab] });
  await release({ releaseId: "checkout-2.4.1", artifacts: [aab] });
  await deploy([ipa]);
  const remove = async (path: string) => (await server.call(base(path), { method: "DELETE" })).status;
  expect(await remove("releases/checkout-2.4.0")).toBe(409);
  expect(await remove("deployments/run-7-1")).toBe(204);
  expect(await remove("releases/checkout-2.4.0")).toBe(204);
  expect(await remove("releases/checkout-2.4.0")).toBe(404);
  // The file of another release stays. The other one can be registered again, correctly.
  expect(server.db.prepare("SELECT id FROM artifacts").all()).toEqual([{ id: AAB }]);
  expect((await release({ commitSha: OTHER_COMMIT, artifacts: [{ ...ipa, buildNumber: "242" }] })).status).toBe(201);
  expect(await audited("release.delete")).toEqual([
    { target: "checkout-2.4.0", details: { commitSha: COMMIT, repository: RELEASE.repository, artifacts: [IPA, AAB] } },
  ]);
  expect(await audited("deployment.delete")).toEqual([
    { target: "run-7-1", details: { releaseId: "checkout-2.4.0", environment: "production", platforms: ["ios"] } },
  ]);
});

it("adds the registry to a database made before it, empty, and keeps it when the server restarts", async () => {
  const path = `${process.env.TMPDIR ?? "/tmp"}/pulso-registry-${shortId()}.db`;
  openDb(path).close();
  const old = new DatabaseSync(path);
  old.exec(`DROP TABLE deployment_targets; DROP TABLE deployments; DROP TABLE release_artifacts; DROP TABLE artifacts;
    DROP TABLE releases;
    INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('old', 'Old', 'pk_old', 'x', 1);
    INSERT INTO events (id, app_id, kind, name, ts, received_at, release_id) VALUES ('e', 'old', 'track', 'opened', 1, 1, 'web-1');`);
  old.close();

  const migrated = openDb(path);
  const upgraded = await otaServer({ db: migrated });
  // IDs seen in events do not become releases.
  expect((await upgraded.call("/api/apps/old/releases")).body).toEqual({ releases: [], next: null });
  await upgraded.call("/api/apps/old/releases", { method: "POST", body: { releaseId: "web-1", commitSha: COMMIT } });
  migrated.close();

  const reopened = openDb(path);
  const restarted = await otaServer({ db: reopened });
  expect((await restarted.call("/api/apps/old/releases/web-1")).body.commitSha).toBe(COMMIT);
  expect({ ...reopened.prepare("SELECT release_id FROM events").get() }).toEqual({ release_id: "web-1" });
  reopened.close();
});
