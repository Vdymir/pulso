import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { channelSchema, MAX_ASSETS, MAX_MANIFEST_LENGTH, otaManifestSchema, runtimeVersionSchema } from "../src/ota-schemas.ts";
import { type CliServer, hermes, makeProject, MD5, SOURCE_MAP, startCli } from "./helpers/ota-cli.ts";
import { RELEASE, setUpApp } from "./helpers/ota-app.ts";
import { makeSigner, type Signer } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";

const OTHER = "1".repeat(64);
const ALL = "commit,release,source-map,build,signature,rollback,unit,integration,e2e";

let signer: Signer;
let other: Signer;
let cli: CliServer;
beforeAll(async () => {
  [signer, other, cli] = await Promise.all([makeSigner(), makeSigner(), startCli()]);
});
afterAll(() => cli.stop());

/** The statuses of a report by check, with the platform when there is one. */
const statuses = (report: any): Record<string, string> =>
  Object.fromEntries(report.checks.map((c: any) => [[c.check, c.platform].filter(Boolean).join(" "), c.status]));
const detailOf = (report: any, check: string): string => report.checks.find((c: any) => c.check === check).detail;

const setUp = (options?: Parameters<typeof makeProject>[2]) => setUpApp(cli, signer, options);

describe("pulso ota validate", () => {
  it("confirms an export with all its evidence, changes nothing and shows no secret", async () => {
    const app = await setUp();
    const previous = await app.publish();
    await app.project.setBundle("two");
    const artifactId = await app.artifact();
    await app.register(artifactId);
    const evidence = await app.prove(artifactId, { url: "https://example.invalid/runs/7" });
    cli.writes.length = 0;
    const args = ["--private-key", signer.key, "--release", RELEASE, "--commit", app.commitSha, "--evidence", evidence];
    const { code, out, err, report } = await app.validate(args);
    expect(report.checks.filter((c: any) => c.status !== "pass")).toEqual([]);
    expect(code).toBe(0);
    expect(cli.writes).toEqual([]);
    expect(report).toMatchObject({
      version: 1,
      result: "pass",
      app: app.appId,
      channel: "production",
      artifactId,
      commitSha: app.commitSha,
      releaseId: RELEASE,
      platforms: [
        { platform: "ios", runtimeVersion: "1.0.0-ios", rollbackTo: previous },
        { platform: "android", runtimeVersion: "1.0.0-android" },
      ],
    });
    expect(err).toContain("Ready to publish");
    // Whoever had a signed manifest could publish it.
    for (const secret of [app.token, "PRIVATE KEY", '"sig"', "launchAsset"]) expect(out + err).not.toContain(secret);

    // What it checked is what is published.
    const id = await app.publish();
    const { manifest } = (await cli.server.call(`/api/apps/${app.appId}/ota/updates/${id}`)).body;
    const sent = Buffer.from(JSON.parse(manifest).launchAsset.hash, "base64url").toString("hex");
    expect(report.platforms[0].bundleSha256).toBe(sent);
  }, 30_000);

  it("tells missing evidence from failures, and accepts it only when asked to", async () => {
    const app = await setUp();
    await Bun.file(`${app.project.dir}/dist/_expo/ios.hbc.map`).delete();
    const { code, report } = await app.validate();
    expect(code).toBe(3);
    expect(report.result).toBe("incomplete");
    const found = statuses(report);
    expect(Object.keys(found).filter((name) => found[name] === "missing")).toEqual([
      ...["release", "source-map ios", "build ios", "build android", "signature", "rollback ios", "rollback android"],
      ...["unit", "integration", "e2e"],
    ]);
    expect(Object.values(found)).not.toContain("fail");

    const some = await app.validate(["--allow-missing", "release,build"]);
    expect(some.code).toBe(3);
    const all = await app.validate(["--allow-missing", ALL]);
    expect(all.code).toBe(0);
    expect(all.report.checks.find((c: any) => c.check === "unit")).toMatchObject({ status: "missing", allowed: true });
    expect(all.err).toContain("10 allowed without evidence");
  }, 30_000);

  it("fails on what contradicts the export, even if missing evidence is allowed", async () => {
    const app = await setUp();
    const { project } = app;
    const artifactId = await app.artifact();
    await app.register(artifactId, "2".repeat(40));
    const [foreign, failed, stale] = await Promise.all([
      app.prove(OTHER),
      app.prove(artifactId, { status: "failed" }),
      app.prove(artifactId, { commitSha: "2".repeat(40) }),
    ]);
    const failing = async (extra: string[]) => {
      const { code, report } = await app.validate(["--allow-missing", ALL, ...extra]);
      expect(code).toBe(2);
      const found = statuses(report);
      return Object.keys(found).filter((name) => found[name] === "fail");
    };
    const tests = ["unit", "integration", "e2e"];
    expect(
      await Promise.all([
        failing(["--release", RELEASE]),
        failing(["--commit", "2".repeat(40)]),
        failing(["--private-key", other.key]),
        failing(["--certificate", other.certificate]),
        failing(["--evidence", foreign]),
        failing(["--evidence", failed]),
        failing(["--evidence", stale]),
        failing(["--runtime-version", "versión"]),
      ]),
    ).toEqual([["release"], ["commit"], ["signature"], ["certificate"], tests, tests, tests, ["runtime ios", "runtime android"]]);

    // Damage of the files, one kind on each platform.
    const bundle = hermes("ios one");
    bundle[130]! ^= 1;
    await project.write("dist/_expo/ios.hbc", bundle);
    await project.write("dist/_expo/ios.hbc.map", SOURCE_MAP.replace("AAAA", ""));
    expect(await failing([])).toEqual(["bundle ios", "source-map ios"]);
    await project.setBundle("one");
    await project.write(`dist/assets/${MD5}`, "another image");
    expect(await failing(["--platform", "ios"])).toEqual(["assets ios"]);
    await Bun.file(`${project.dir}/dist/assets/${MD5}`).delete();
    expect(await failing(["--platform", "android"])).toEqual(["assets android"]);
  }, 30_000);

  it("checks where the update would go", async () => {
    const [moved, preview] = await Promise.all([
      setUp({ updates: { url: "https://user:hunter2@example.invalid/v1/updates/x?key=hunter2" } }),
      setUp({ updates: { requestHeaders: { "expo-channel-name": "preview" } } }),
    ]);
    const [wrong, warned] = await Promise.all([moved.validate(), preview.validate()]);
    expect(statuses(wrong.report).target).toBe("fail");
    expect(wrong.out + wrong.err).not.toContain("hunter2");
    expect(statuses(warned.report).target).toBe("warn");
    await cli.server.call(`/api/apps/${preview.appId}/ota`, { method: "PUT", body: { enabled: false } });
    expect(statuses((await preview.validate()).report).target).toBe("fail");

    // Uncommitted changes make the commit unknown, not wrong.
    await preview.project.write("package.json", '{"name":"changed"}');
    expect(statuses((await preview.validate()).report).commit).toBe("missing");
  }, 30_000);

  it("only counts a rollback that would work", async () => {
    const app = await setUp();
    const first = await app.publish();
    // Going back to the same content undoes nothing.
    expect(statuses((await app.validate()).report)["rollback ios"]).toBe("missing");
    await app.project.setBundle("two");
    const { body } = await cli.server.call(`/api/apps/${app.appId}/ota/updates/${first}`);
    cli.answers.intercept = (path) =>
      path.endsWith(`/ota/updates/${first}`)
        ? Promise.resolve(Response.json({ ...body, manifest: body.manifest.replace("Demo", "Evil") }))
        : null;
    const tampered = await app.validate();
    cli.answers.intercept = null;
    expect(statuses(tampered.report)).toMatchObject({ "rollback ios": "fail", "rollback android": "pass" });
    await Bun.$`rm -r ${cli.server.otaDir}/${app.appId}`;
    const lost = await app.validate();
    expect(statuses(lost.report)).toMatchObject({ "rollback ios": "fail", "rollback android": "fail" });
    expect(detailOf(lost.report, "rollback")).toContain("The server lost 3 files");
  }, 30_000);

  it("hides the secrets that a tool prints, on one line", async () => {
    const app = await setUp();
    const secret = "s3cr3t-value-of-the-build";
    await app.project.write(
      "node_modules/expo-updates/cli.cjs",
      "console.error('boom ' + process.env.BUILD_SECRET + '\\n::error::forged'); process.exit(1);",
    );
    const { out, err, report } = await app.validate([], { BUILD_SECRET: secret });
    expect(out + err).not.toContain(secret);
    expect(detailOf(report, "runtime")).toContain("boom *** ::error::forged");
  }, 30_000);

  it("exits with 1 and no report when it cannot validate", async () => {
    const app = await setUp();
    const bad = await tempDir("ota-evidence");
    await Bun.write(
      `${bad}/e2e.json`,
      JSON.stringify({ kind: "e2e", artifactId: OTHER, commitSha: app.commitSha, status: "passed" }),
    );
    const args = ["--project", app.project.dir, "--channel", "production"];
    const results = await Promise.all([
      app.validate(["--evidence", bad]),
      app.validate(["--allow-missing", "unit,nothing"]),
      app.validate(["--dir", bad]),
      cli.run("validate", app.appId, args, "pat_wrong"),
      cli.run("validate", app.appId, ["--project", app.project.dir]),
      cli.run("validate", app.appId, [...args, "--message", "x"]),
    ]);
    const reasons = [
      "invalid platforms",
      "Unknown check: nothing",
      "No Expo export",
      "HTTP 401",
      "pulso ota validate",
      "--message",
    ];
    for (const [i, { code, out, err }] of results.entries()) {
      expect({ code, out }).toEqual({ code: 1, out: "" });
      expect(err).toContain(reasons[i]!);
    }
  }, 30_000);

  it("applies the limits of the server", async () => {
    const load = (name: string) => import(new URL(`../../../packages/cli/${name}`, import.meta.url).pathname);
    const [{ LIMITS }, { FILE_LIMITS }] = await Promise.all([load("ota-validate.js"), load("ota-files.js")]);
    for (const channel of ["production", "", "-x", "a b", "x".repeat(64), "x".repeat(65)])
      expect(LIMITS.channel.test(channel)).toBe(channelSchema.safeParse(channel).success);
    for (const version of ["1.0.0", "", " 1", "1 0", "1 ", "ñ", "x".repeat(128), "x".repeat(129)])
      expect(LIMITS.runtimeVersion.test(version)).toBe(runtimeVersionSchema.safeParse(version).success);
    const { fileExtension } = otaManifestSchema.shape.assets.element.shape;
    for (const extension of [".png", ".", "png", ".a.b", `.${"x".repeat(33)}`])
      expect(FILE_LIMITS.fileExtension.test(extension)).toBe(fileExtension.safeParse(extension).success);
    expect([FILE_LIMITS.assets, LIMITS.manifestLength]).toEqual([MAX_ASSETS, MAX_MANIFEST_LENGTH]);
  });
});

describe("pulso ota artifact", () => {
  it("identifies an export by its shipped files, without a server or a token", async () => {
    const { dir, setBundle, write } = await makeProject("app", signer);
    const id = async () => {
      const { code, out } = await cli.spawn(["artifact", "--dir", `${dir}/dist`], { PULSO_API_TOKEN: "" });
      expect(code).toBe(0);
      return out.trim();
    };
    const first = await id();
    // The recipe of protocol/release-registry.md.
    const files = ["_expo/android.hbc", "_expo/ios.hbc", `assets/${MD5}`, "metadata.json", "www.bundle/page.html"];
    const list = await Bun.$`shasum -a 256 ${files}`.cwd(`${dir}/dist`).text();
    expect(first).toBe(Bun.CryptoHasher.hash("sha256", list, "hex"));
    await write("dist/_expo/ios.hbc.map", "{}");
    expect(await id()).toBe(first);
    await setBundle("two");
    expect(await id()).not.toBe(first);
  });
});
