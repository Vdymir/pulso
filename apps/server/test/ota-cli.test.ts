import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { ADMIN, makeSigner, otaServer, type OtaServer, PUBLIC_URL, readPart, type Signer, verifies } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";

const CLI = new URL("../../../packages/cli/index.js", import.meta.url).pathname;
const MD5 = "cb975bba2216ce10a60e6c0ffe9941a2";

let signer: Signer;
let other: Signer;
let server: OtaServer;
let http: ReturnType<typeof Bun.serve>;
/** Requests that change something, as "METHOD path". */
const writes: string[] = [];
/** Set by a test to answer a request in the server's place. */
let intercept: ((path: string) => Promise<Response> | null) | null = null;
beforeAll(async () => {
  [signer, other] = await Promise.all([makeSigner(), makeSigner()]);
  server = await otaServer({ now: Date.now });
  http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const { pathname, search } = new URL(req.url);
      if (req.method !== "GET" && !pathname.endsWith("/missing")) writes.push(`${req.method} ${pathname}`);
      const body = await req.arrayBuffer();
      expect(Buffer.from(body).includes("PRIVATE KEY")).toBe(false);
      const headers = req.headers;
      return intercept?.(pathname) ?? server.app.request(pathname + search, { method: req.method, headers, body });
    },
  });
});
afterAll(() => http.stop(true));

/**
 * A project with an export, and stand-ins for the two Expo commands that the CLI runs. Their output has the shape
 * that SDK 58 prints, with the .env notice that can come before it.
 */
const makeProject = async (appId: string, options: { bundle?: string; assetPath?: string } = {}) => {
  const dir = await tempDir("ota-project");
  const write = (path: string, content: string) => Bun.write(`${dir}/${path}`, content, { createPath: true });
  const updates = { url: `${PUBLIC_URL}/v1/updates/${appId}`, codeSigningCertificate: "./certs/certificate.pem" };
  const setBundle = async (bundle: string) => {
    for (const platform of ["ios", "android"]) await write(`dist/_expo/${platform}.hbc`, `${platform} ${bundle}`);
  };
  await Promise.all([
    write("package.json", '{"name":"demo"}'),
    write("certs/certificate.pem", signer.pem),
    write(`dist/assets/${MD5}`, "an image"),
    write("dist/www.bundle/page.html", "<script>1</script>"),
    setBundle(options.bundle ?? "one"),
    write(
      "dist/metadata.json",
      JSON.stringify({
        version: 0,
        bundler: "metro",
        fileMetadata: Object.fromEntries(
          ["ios", "android"].map((platform) => [
            platform,
            {
              bundle: `_expo/${platform}.hbc`,
              assets: [
                { path: options.assetPath ?? `assets/${MD5}`, ext: "png" },
                { path: "www.bundle/page.html", ext: "html" },
              ],
            },
          ]),
        ),
      }),
    ),
    write("node_modules/expo/package.json", '{"name":"expo","bin":{"expo":"cli.cjs"}}'),
    write(
      "node_modules/expo/cli.cjs",
      `const updates = ${JSON.stringify(updates)};
       const config = { name: "Demo", mode: process.env.NODE_ENV };
       console.log("env: load .env");
       console.log(JSON.stringify(process.argv.includes("public") ? config : { ...config, updates: { ...updates, codeSigningMetadata: { keyid: "main" } } }));`,
    ),
    write("node_modules/expo-updates/package.json", '{"name":"expo-updates","bin":{"expo-updates":"cli.cjs"}}'),
    write(
      "node_modules/expo-updates/cli.cjs",
      'console.log(JSON.stringify({ runtimeVersion: "1.0.0-" + process.argv.at(-1) }));',
    ),
  ]);
  return { dir, setBundle };
};

const run = async (command: string, appId: string, args: string[], token = ADMIN) => {
  const proc = Bun.spawn(["bun", CLI, "ota", command, "--endpoint", `http://127.0.0.1:${http.port}`, "--app", appId, ...args], {
    env: { ...process.env, NODE_ENV: "", PULSO_API_TOKEN: token },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
};
const idOf = (out: string, platform = "ios") => new RegExp(`Published ${platform} .*: ([0-9a-f-]{36})`).exec(out)?.[1] ?? "";
/** The manifest that an installed build receives, checked like expo-updates does. */
const received = async (appId: string, platform = "ios") => {
  const response = await server.ask(appId, { "expo-platform": platform, "expo-runtime-version": `1.0.0-${platform}` });
  expect(response.status).toBe(200);
  const { headers, body } = readPart(response, await response.text());
  expect(verifies(body, headers.get("expo-signature"), signer.pem)).toBe(true);
  return JSON.parse(body);
};

describe("pulso ota", () => {
  it("publishes an export, then rolls back with a new identity and the same files", async () => {
    const { id: appId } = (await server.call("/api/apps", { method: "POST", body: { name: "CLI" } })).body;
    const project = await makeProject(appId);
    const common = ["--project", project.dir];
    const key = ["--private-key", signer.key];
    const args = [...common, ...key, "--channel", "production"];

    expect((await run("publish", appId, args)).err).toContain("Run pulso ota enable first");
    const on = await run("enable", appId, common);
    expect(on.out).toContain(`${PUBLIC_URL}/v1/updates/${appId}`);

    writes.length = 0;
    const dry = await run("publish", appId, [...args, "--dry-run"]);
    expect(dry.out).toContain("Would publish ios 1.0.0-ios → production");
    expect(dry.out).toContain("Files to upload: 4 of 4");
    expect(writes).toEqual([]);

    const first = await run("publish", appId, [...args, "--message", "First"]);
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
      expect((await server.app.request(new URL(asset.url).pathname)).status).toBe(200);
    expect((await received(appId, "android")).id).toBe(idOf(first.out, "android"));

    await project.setBundle("two");
    const second = await run("publish", appId, [...args, "--platform", "ios"]);
    expect(second.out).toContain("Files uploaded: 1 of 3");
    expect((await received(appId)).id).toBe(idOf(second.out));
    expect((await received(appId, "android")).id).toBe(idOf(first.out, "android"));

    const back = await run("rollback", appId, [...common, ...key, "--to", idOf(first.out)]);
    expect(back.code).toBe(0);
    const restored = await received(appId);
    expect(restored.id).toBe(idOf(back.out));
    expect(restored.id).not.toBe(manifest.id);
    expect(Date.parse(restored.createdAt)).toBeGreaterThan(Date.parse(manifest.createdAt));
    expect({ ...restored, id: "", createdAt: "" }).toEqual({ ...manifest, id: "", createdAt: "" });

    const list = (await run("list", appId, ["--platform", "ios"])).out.trimEnd().split("\n");
    expect(list).toHaveLength(3);
    expect(list[0]).toStartWith("* ");
    expect(list[0]).toContain(`(rollback to ${manifest.id})`);
    expect(list[2]).toEndWith('"First"');
    const again = await run("rollback", appId, [...common, ...key, "--to", idOf(back.out)]);
    expect(again.err).toContain("already the current one");
  }, 30_000);

  it("never signs what this key did not sign, sends a wrong key's update or reads outside the export", async () => {
    const appId = await server.createOtaApp(signer);
    const project = await makeProject(appId);
    const args = ["--project", project.dir, "--private-key", signer.key];
    const published = await run("publish", appId, [...args, "--channel", "production"]);
    const id = idOf(published.out);
    await project.setBundle("two");
    expect((await run("publish", appId, [...args, "--channel", "production"])).code).toBe(0);
    writes.length = 0;

    const { body } = await server.call(`/api/apps/${appId}/ota/updates/${id}`);
    intercept = (path) =>
      path.endsWith(`/ota/updates/${id}`)
        ? Promise.resolve(Response.json({ ...body, manifest: body.manifest.replace("Demo", "Evil") }))
        : null;
    const tampered = await run("rollback", appId, [...args, "--to", id]);
    intercept = null;
    expect(tampered).toMatchObject({ code: 1, err: expect.stringContaining("was not signed with this key") });

    const outside = await makeProject(appId, { assetPath: "../package.json" });
    const [wrongKey, escaped] = await Promise.all([
      run("publish", appId, ["--project", project.dir, "--private-key", other.key, "--channel", "production"]),
      run("publish", appId, ["--project", outside.dir, "--private-key", signer.key, "--channel", "production"]),
    ]);
    expect(wrongKey).toMatchObject({ code: 1, err: expect.stringContaining("does not belong to the certificate") });
    expect(escaped).toMatchObject({ code: 1, err: expect.stringContaining("outside of it") });
    expect(writes).toEqual([]);
  }, 30_000);

  it("publishes and rolls back with a token that can only do that", async () => {
    const appId = await server.createOtaApp(signer);
    const body = { name: "CI", scopes: ["ota"], appIds: [appId] };
    const { secret } = (await server.call("/api/access/tokens", { method: "POST", body })).body;
    const project = await makeProject(appId);
    const common = ["--project", project.dir];
    const args = [...common, "--private-key", signer.key];
    const publish = () => run("publish", appId, [...args, "--channel", "production", "--platform", "ios"], secret);
    const first = await publish();
    expect(first).toMatchObject({ code: 0, err: "" });
    await project.setBundle("two");
    expect((await publish()).code).toBe(0);
    expect((await run("rollback", appId, [...args, "--to", idOf(first.out)], secret)).code).toBe(0);
    const [list, enable, disable] = await Promise.all([
      run("list", appId, [], secret),
      run("enable", appId, common, secret),
      run("disable", appId, [], secret),
    ]);
    expect(list.out.trimEnd().split("\n")).toHaveLength(3);
    for (const refused of [enable, disable])
      expect(refused).toMatchObject({ code: 1, err: expect.stringContaining("the token lacks the manage scope") });
  }, 30_000);

  it("explains wrong usage before asking the server anything", async () => {
    const [missing, extra, spanish] = await Promise.all([
      run("publish", "app", ["--channel", "production"]),
      run("list", "app", ["--message", "x"]),
      run("list", "app", ["--platform", "web", "--lang", "es"]),
    ]);
    expect(missing).toMatchObject({ code: 1, err: expect.stringContaining("pulso ota publish --endpoint URL") });
    expect(extra.err).toContain("ota list does not take --message");
    expect(spanish.err).toContain("Se espera --platform ios o android");
  });
});
