import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { makeSigner, PUBLIC_URL, readPart, type Signer, verifies } from "./helpers/ota.ts";
import { type CliServer, makeProject, startCli } from "./helpers/ota-cli.ts";

let signer: Signer;
let other: Signer;
let cli: CliServer;
beforeAll(async () => {
  [signer, other, cli] = await Promise.all([makeSigner(), makeSigner(), startCli()]);
});
afterAll(() => cli.stop());

const idOf = (out: string, platform = "ios") => new RegExp(`Published ${platform} .*: ([0-9a-f-]{36})`).exec(out)?.[1] ?? "";
/** The manifest that an installed build receives, checked like expo-updates does. */
const received = async (appId: string, platform = "ios") => {
  const response = await cli.server.ask(appId, { "expo-platform": platform, "expo-runtime-version": `1.0.0-${platform}` });
  expect(response.status).toBe(200);
  const { headers, body } = readPart(response, await response.text());
  expect(verifies(body, headers.get("expo-signature"), signer.pem)).toBe(true);
  return JSON.parse(body);
};

describe("pulso ota", () => {
  it("publishes an export, then rolls back with a new identity and the same files", async () => {
    const { id: appId } = (await cli.server.call("/api/apps", { method: "POST", body: { name: "CLI" } })).body;
    const project = await makeProject(appId, signer);
    const common = ["--project", project.dir];
    const key = ["--private-key", signer.key];
    const args = [...common, ...key, "--channel", "production"];

    expect((await cli.run("publish", appId, args)).err).toContain("Run pulso ota enable first");
    const on = await cli.run("enable", appId, common);
    expect(on.out).toContain(`${PUBLIC_URL}/v1/updates/${appId}`);

    cli.writes.length = 0;
    const dry = await cli.run("publish", appId, [...args, "--dry-run"]);
    expect(dry.out).toContain("Would publish ios 1.0.0-ios → production");
    expect(dry.out).toContain("Files to upload: 4 of 4");
    expect(cli.writes).toEqual([]);

    const first = await cli.run("publish", appId, [...args, "--message", "First"]);
    expect(first).toMatchObject({ code: 0, err: "" });
    const manifest = await received(appId);
    expect(manifest).toMatchObject({
      id: idOf(first.out),
      runtimeVersion: "1.0.0-ios",
      metadata: { channel: "production", platform: "ios" },
      extra: { expoClient: { name: "Demo", mode: "production" } },
    });
    // HTML from the export reaches the app with its extension, but the server never serves it as HTML.
    expect(manifest.assets.map((a: any) => [a.fileExtension, a.contentType])).toEqual([
      [".png", "image/png"],
      [".html", "application/octet-stream"],
    ]);
    for (const asset of [manifest.launchAsset, ...manifest.assets])
      expect((await cli.server.app.request(new URL(asset.url).pathname)).status).toBe(200);
    expect((await received(appId, "android")).id).toBe(idOf(first.out, "android"));

    await project.setBundle("two");
    const second = await cli.run("publish", appId, [...args, "--platform", "ios"]);
    expect(second.out).toContain("Files uploaded: 1 of 3");
    expect((await received(appId)).id).toBe(idOf(second.out));
    expect((await received(appId, "android")).id).toBe(idOf(first.out, "android"));

    const back = await cli.run("rollback", appId, [...common, ...key, "--to", idOf(first.out)]);
    expect(back.code).toBe(0);
    const restored = await received(appId);
    expect(restored.id).toBe(idOf(back.out));
    expect(restored.id).not.toBe(manifest.id);
    expect(Date.parse(restored.createdAt)).toBeGreaterThan(Date.parse(manifest.createdAt));
    expect({ ...restored, id: "", createdAt: "" }).toEqual({ ...manifest, id: "", createdAt: "" });

    const list = (await cli.run("list", appId, ["--platform", "ios"])).out.trimEnd().split("\n");
    expect(list).toHaveLength(3);
    expect(list[0]).toStartWith("* ");
    expect(list[0]).toContain(`(rollback to ${manifest.id})`);
    expect(list[2]).toEndWith('"First"');
    const again = await cli.run("rollback", appId, [...common, ...key, "--to", idOf(back.out)]);
    expect(again.err).toContain("already the current one");
  }, 30_000);

  it("never signs what this key did not sign, sends a wrong key's update or reads outside the export", async () => {
    const appId = await cli.server.createOtaApp(signer);
    const project = await makeProject(appId, signer);
    const args = ["--project", project.dir, "--private-key", signer.key];
    const published = await cli.run("publish", appId, [...args, "--channel", "production"]);
    const id = idOf(published.out);
    await project.setBundle("two");
    expect((await cli.run("publish", appId, [...args, "--channel", "production"])).code).toBe(0);
    cli.writes.length = 0;

    const { body } = await cli.server.call(`/api/apps/${appId}/ota/updates/${id}`);
    cli.answers.intercept = (path) =>
      path.endsWith(`/ota/updates/${id}`)
        ? Promise.resolve(Response.json({ ...body, manifest: body.manifest.replace("Demo", "Evil") }))
        : null;
    const tampered = await cli.run("rollback", appId, [...args, "--to", id]);
    cli.answers.intercept = null;
    expect(tampered).toMatchObject({ code: 1, err: expect.stringContaining("was not signed with this key") });

    const outside = await makeProject(appId, signer, { assetPath: "../package.json" });
    const [wrongKey, escaped] = await Promise.all([
      cli.run("publish", appId, ["--project", project.dir, "--private-key", other.key, "--channel", "production"]),
      cli.run("publish", appId, ["--project", outside.dir, "--private-key", signer.key, "--channel", "production"]),
    ]);
    expect(wrongKey).toMatchObject({ code: 1, err: expect.stringContaining("does not belong to the certificate") });
    expect(escaped).toMatchObject({ code: 1, err: expect.stringContaining("outside of it") });
    expect(cli.writes).toEqual([]);
  }, 30_000);

  it("publishes and rolls back with a token that can only do that", async () => {
    const appId = await cli.server.createOtaApp(signer);
    const body = { name: "CI", scopes: ["ota"], appIds: [appId] };
    const { secret } = (await cli.server.call("/api/access/tokens", { method: "POST", body })).body;
    const project = await makeProject(appId, signer);
    const common = ["--project", project.dir];
    const args = [...common, "--private-key", signer.key];
    const publish = () => cli.run("publish", appId, [...args, "--channel", "production", "--platform", "ios"], secret);
    const first = await publish();
    expect(first).toMatchObject({ code: 0, err: "" });
    await project.setBundle("two");
    expect((await publish()).code).toBe(0);
    expect((await cli.run("rollback", appId, [...args, "--to", idOf(first.out)], secret)).code).toBe(0);
    const [list, enable, disable] = await Promise.all([
      cli.run("list", appId, [], secret),
      cli.run("enable", appId, common, secret),
      cli.run("disable", appId, [], secret),
    ]);
    expect(list.out.trimEnd().split("\n")).toHaveLength(3);
    for (const refused of [enable, disable])
      expect(refused).toMatchObject({ code: 1, err: expect.stringContaining("the token lacks the manage scope") });
  }, 30_000);

  it("explains wrong usage before asking the server anything", async () => {
    const [missing, extra, spanish] = await Promise.all([
      cli.run("publish", "app", ["--channel", "production"]),
      cli.run("list", "app", ["--message", "x"]),
      cli.run("list", "app", ["--platform", "web", "--lang", "es"]),
    ]);
    expect(missing).toMatchObject({ code: 1, err: expect.stringContaining("pulso ota publish --endpoint URL") });
    expect(extra.err).toContain("ota list does not take --message");
    expect(spanish.err).toContain("Se espera --platform ios o android");
  });
});
