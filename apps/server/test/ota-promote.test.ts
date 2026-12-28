import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { type CliServer, MD5, startCli } from "./helpers/ota-cli.ts";
import { RELEASE, setUpApp } from "./helpers/ota-app.ts";
import { isoOf, makeSigner, type Signer, verifies } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";
import { nowMillis } from "../src/util.ts";

const HOUR = 3_600_000;

let signer: Signer;
let other: Signer;
let cli: CliServer;
beforeAll(async () => {
  [signer, other, cli] = await Promise.all([makeSigner(), makeSigner(), startCli()]);
});
afterAll(() => cli.stop());

/** An export published in preview and validated for production, with everything that `ota promote` asks for. */
const setUp = async (validation: string[] = []) => {
  const app = await setUpApp(cli, signer);
  const artifactId = await app.artifact();
  await app.register(artifactId);
  const evidence = await app.prove(artifactId);
  const sourceId = await app.publish("preview");
  const folder = await tempDir("ota-report");
  /** Writes a report, by default the one that validating now gives. Returns its path. */
  const save = async (name: string, report: unknown) => {
    await Bun.write(`${folder}/${name}.json`, JSON.stringify(report));
    return `${folder}/${name}.json`;
  };
  const { code, report } = await app.validate([
    ...["--release", RELEASE, "--evidence", evidence, "--private-key", signer.key, "--allow-missing", "rollback"],
    ...validation,
  ]);
  expect(code).toBe(0);
  const path = await save("report", report);
  const flags = { from: "preview", channel: "production", report: path, "private-key": signer.key, project: app.project.dir };
  const promote = (over: Record<string, string> = {}, extra: string[] = [], token = app.token) =>
    cli.run("promote", app.appId, [...Object.entries({ ...flags, ...over }).flatMap(([k, v]) => [`--${k}`, v]), ...extra], token);
  const list = async (channel = "production") =>
    (await cli.server.call(`/api/apps/${app.appId}/ota/updates?channel=${channel}`)).body.updates as any[];
  const read = async (id: string) => (await cli.server.call(`/api/apps/${app.appId}/ota/updates/${id}`)).body;
  const promotedId = async (platform = "ios") => (await list()).find((u) => u.platform === platform)?.id as string;
  return { ...app, artifactId, sourceId, report, save, promote, list, read, promotedId };
};
type App = Awaited<ReturnType<typeof setUp>>;

/** Runs a promotion that must be refused without sending anything that changes the server. */
const refused = async (app: App, reason: string, ...args: Parameters<App["promote"]>) => {
  cli.writes.length = 0;
  const { code, out, err } = await app.promote(...args);
  expect(err).toContain(reason);
  expect({ code, out, writes: cli.writes }).toEqual({ code: 1, out: "", writes: [] });
};
const DEPLOYMENT = { deployment: "9382716450", environment: "production" };

describe("pulso ota promote", () => {
  it("publishes the content of the source with a new identity, channel and signature, once", async () => {
    const app = await setUp();
    // Nothing runs the exporter or takes the runtime version from the project again.
    await app.project.write("node_modules/expo-updates/cli.cjs", "process.exit(1);");
    cli.writes.length = 0;
    const dry = await app.promote(DEPLOYMENT, ["--dry-run"]);
    expect(dry).toMatchObject({ code: 0, err: "" });
    expect(dry.out).toContain("Would publish ios 1.0.0-ios → production");
    expect(cli.writes).toEqual([]);

    const first = await app.promote(DEPLOYMENT);
    expect(first).toMatchObject({ code: 0, err: "" });
    const base = `/api/apps/${app.appId}`;
    expect(cli.writes).toEqual([`POST ${base}/ota/updates`, `POST ${base}/deployments`]);
    for (const secret of [app.token, "PRIVATE KEY", "launchAsset"]) expect(first.out).not.toContain(secret);

    const [source, promoted] = await Promise.all([app.read(app.sourceId), app.promotedId().then(app.read)]);
    const [before, after] = [source, promoted].map((u) => JSON.parse(u.manifest));
    expect(verifies(promoted.manifest, `sig="${promoted.signature.sig}"`, signer.pem)).toBe(true);
    expect(after.id).not.toBe(before.id);
    expect(Date.parse(after.createdAt)).toBeGreaterThan(Date.parse(before.createdAt));
    expect(after.metadata).toEqual({ channel: "production", platform: "ios" });
    const same = { id: "", createdAt: "", metadata: {} };
    expect({ ...after, ...same }).toEqual({ ...before, ...same });
    expect(promoted).toMatchObject({ message: `Promoted from preview · ${RELEASE}`, rollbackOf: null, current: true });
    expect((await app.read(app.sourceId)).current).toBe(true);

    const deployment = (await cli.server.call(`${base}/deployments/${DEPLOYMENT.deployment}`)).body;
    expect(deployment).toMatchObject({ releaseId: RELEASE, commitSha: app.commitSha, environment: "production" });
    expect(deployment.targets).toMatchObject([
      { platform: "ios", artifactId: app.artifactId, runtimeVersion: "1.0.0-ios", channel: "production", updateId: after.id },
      { platform: "android", artifactId: app.artifactId, updateId: await app.promotedId("android") },
    ]);

    // The same job again finds everything done.
    cli.writes.length = 0;
    const again = await app.promote(DEPLOYMENT);
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(again.out).toContain(`Already published ios 1.0.0-ios → production: ${after.id}`);
    expect(cli.writes).toEqual([`POST ${base}/deployments`]);
    expect(await app.list()).toHaveLength(2);
    await refused(app, "already registered for something else", { ...DEPLOYMENT, environment: "staging" });
  }, 30_000);

  it("refuses evidence that is missing, stale, incomplete or about something else", async () => {
    const app = await setUp();
    const { report } = app;
    const without = (name: string) => report.checks.filter((c: any) => c.check !== name);
    const changed = (name: string, value: unknown) =>
      report.checks.map((c: any) => (c.check === name ? { ...c, ...(value as object) } : c));
    const cases: [string, unknown][] = [
      ["is not a report of ota validate", { version: 1 }],
      ["is not a report of ota validate", { ...report, version: 2 }],
      ["The report is of app other", { ...report, app: "other" }],
      ["The report is of channel preview", { ...report, channel: "preview" }],
      ["The report is of export 111", { ...report, artifactId: "1".repeat(64) }],
      ["does not cover ios", { ...report, checks: without("e2e") }],
      ["does not cover android", { ...report, platforms: report.platforms.slice(0, 1) }],
      ["does not say that the export can be published", { ...report, result: "incomplete" }],
      ["does not say that the export can be published", { ...report, checks: changed("e2e", { status: "fail" }) }],
      ["does not confirm the commit", { ...report, checks: changed("commit", { status: "missing", allowed: true }) }],
      ["does not confirm the release", { ...report, releaseId: null }],
      ["only good for 24 hours", { ...report, checkedAt: isoOf(nowMillis() - 25 * HOUR) }],
      ["only good for 24 hours", { ...report, checkedAt: isoOf(nowMillis() + HOUR) }],
      ["only good for 24 hours", { ...report, checkedAt: null }],
      [
        "The report is of another ios bundle",
        { ...report, platforms: report.platforms.map((p: any) => ({ ...p, bundleSha256: null })) },
      ],
    ];
    for (const [i, [reason, value]] of cases.entries())
      await refused(app, reason, { report: await app.save(`case-${i}`, value) });
    await refused(app, "There is no JSON report", { report: "/nonexistent/report.json" });
  }, 60_000);

  it("refuses files that are not the validated ones or not the ones in the source channel", async () => {
    const app = await setUp();
    const { project } = app;
    await project.write(`dist/assets/${MD5}`, "another image");
    await refused(app, "The report is of export");
    await project.write(`dist/assets/${MD5}`, "an image");

    // Preview moves on to another export, so this one is no longer what people test there.
    await project.setBundle("two");
    const second = await app.publish("preview");
    await project.setBundle("one");
    await refused(app, `another ios update, ${second}`);
    await refused(app, "staging has no ios update", { from: "staging" });

    // A server that changes what was signed cannot get it signed for production.
    await cli.run("rollback", app.appId, ["--project", project.dir, "--private-key", signer.key, "--to", app.sourceId]);
    const id = (await app.list("preview"))[0].id as string;
    const body = await app.read(id);
    cli.answers.intercept = (path) =>
      path.endsWith(`/ota/updates/${id}`)
        ? Promise.resolve(Response.json({ ...body, manifest: body.manifest.replace("Demo", "Evil") }))
        : null;
    await refused(app, "was not signed with this key", { platform: "ios" });
    cli.answers.intercept = null;
    expect(await app.list()).toEqual([]);
  }, 60_000);

  it("checks the key, the token, the release and the destination again", async () => {
    const app = await setUp();
    const { appId, project } = app;
    await refused(app, "does not belong to the certificate", { "private-key": other.key });
    await refused(app, "certificate: The server does not have this certificate", {
      "private-key": other.key,
      certificate: other.certificate,
    });
    await refused(app, "HTTP 401", {}, [], "pat_wrong");
    const onlyOta = { name: "OTA", scopes: ["ota"], appIds: [appId] };
    const { secret } = (await cli.server.call("/api/access/tokens", { method: "POST", body: onlyOta })).body;
    await refused(app, "the token lacks the releases scope", {}, [], secret);
    await refused(app, "must be different", { channel: "preview" });
    await refused(app, "--deployment and --environment together", { deployment: "1" });
    await refused(app, "--deployment and --environment together", { deployment: "[1]", environment: "production" });

    // The builds that the report saw are no longer registered.
    const remove = (path: string) => cli.server.call(`/api/apps/${appId}/${path}`, { method: "DELETE" });
    await remove("deployments/store");
    await refused(app, "build ios: No native build is registered");
    await remove(`releases/${RELEASE}`);
    await refused(app, `release: Release ${RELEASE} was not found`);
    await cli.server.call(`/api/apps/${appId}/ota`, { method: "PUT", body: { enabled: false } });
    await refused(app, "target: OTA updates are off");
    expect(await app.list()).toEqual([]);
    expect(await Bun.file(`${project.dir}/dist/metadata.json`).exists()).toBe(true);
  }, 60_000);

  it("can be repeated after any failure without publishing twice", async () => {
    const app = await setUp();
    const failOn = (end: string, answer: () => Promise<Response>) => {
      cli.answers.intercept = (path) => (path.endsWith(end) ? answer() : null);
    };
    // The server loses a file, and the upload that repairs it fails.
    await Bun.$`rm -r ${cli.server.otaDir}/${app.appId}`;
    const down = () => Promise.resolve(Response.json({ error: "down" }, { status: 503 }));
    cli.answers.intercept = (path) => (/\/ota\/assets\/[\w-]{43}$/.test(path) ? down() : null);
    expect(await app.promote(DEPLOYMENT)).toMatchObject({ code: 1, err: expect.stringContaining("HTTP 503") });
    expect(await app.list()).toEqual([]);

    failOn("/deployments", down);
    // The list of deployments also ends like that, so the build cannot be checked and nothing is published.
    expect((await app.promote(DEPLOYMENT)).code).toBe(1);
    expect(await app.list()).toEqual([]);

    // Published, but its deployment was not registered.
    let reads = 0;
    failOn("/deployments", () => {
      reads++;
      return reads > 2
        ? down()
        : cli.server.app.request(`/api/apps/${app.appId}/deployments`, {
            headers: { authorization: `Bearer ${app.token}` },
          });
    });
    const half = await app.promote(DEPLOYMENT);
    expect(half).toMatchObject({ code: 1, err: expect.stringContaining("The update is published, but its deployment") });
    expect(half.out).toContain("Files uploaded: 4 of 4");
    cli.answers.intercept = null;
    const id = await app.promotedId();
    const again = await app.promote(DEPLOYMENT);
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(again.out).toContain(`Already published ios 1.0.0-ios → production: ${id}`);
    expect(await app.list()).toHaveLength(2);
    const { targets } = (await cli.server.call(`/api/apps/${app.appId}/deployments/${DEPLOYMENT.deployment}`)).body;
    expect(targets[0].updateId).toBe(id);
  }, 60_000);

  it("does not undo a later update when an old job runs again", async () => {
    const app = await setUp();
    expect((await app.promote({ platform: "ios" })).code).toBe(0);
    const id = await app.promotedId();
    await app.project.setBundle("two");
    const newer = await app.publish();
    await app.project.setBundle("one");
    await refused(app, `pulso ota rollback --to ${id}`, { platform: "ios" });
    expect(await app.promotedId()).toBe(newer);
    // Android never had this export in production, but had something newer than the source.
    const android = await app.promote({ platform: "android" });
    expect(android).toMatchObject({ code: 0, err: expect.stringContaining("Warning: this replaces android") });
  }, 60_000);

  it("goes on without a build only if the report accepted it, and says when the app config changed", async () => {
    const app = await setUp(["--allow-missing", "rollback,build"]);
    await cli.server.call(`/api/apps/${app.appId}/deployments/store`, { method: "DELETE" });
    await refused(app, "build ios");
    const checks = app.report.checks.map((c: any) => (c.check === "build" ? { ...c, status: "missing", allowed: true } : c));
    const report = await app.save("accepted", { ...app.report, checks });
    const spanish = await app.promote({ report }, ["--lang", "es", "--dry-run"]);
    expect(spanish.code).toBe(0);
    expect(spanish.err).toContain("Aviso: build ios: No hay ninguna build nativa registrada");
    expect(spanish.err).not.toContain("configuración");

    const expo = "node_modules/expo/cli.cjs";
    const command = await Bun.file(`${app.project.dir}/${expo}`).text();
    await app.project.write(expo, command.replace('"Demo"', '"Another"'));
    const { code, err } = await app.promote({ report });
    expect(code).toBe(0);
    expect(err).toContain("ios keeps the app config that was tested. In this project these fields are different: name");
    // Production gets what was tested, not what the project says now.
    const { manifest } = await app.read(await app.promotedId());
    expect(JSON.parse(manifest).extra.expoClient.name).toBe("Demo");
  }, 60_000);

  it("explains wrong usage before asking the server anything", async () => {
    const results = await Promise.all([
      cli.run("promote", "app", ["--channel", "production"]),
      cli.run("promote", "app", ["--from", "a", "--channel", "b", "--report", "r", "--private-key", "k", "--evidence", "e"]),
    ]);
    expect(results[0]).toMatchObject({ code: 1, err: expect.stringContaining("pulso ota promote --endpoint URL") });
    expect(results[1]?.err).toContain("ota promote does not take --evidence");
  });
});
