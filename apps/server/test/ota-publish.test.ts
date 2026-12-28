import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { isoOf, makeSigner, otaServer, type OtaServer, PUBLIC_URL, sha256, signed, type Signer } from "./helpers/ota.ts";

let signer: Signer;
let other: Signer;
let server: OtaServer;
let appId: string;
beforeAll(async () => {
  [signer, other] = await Promise.all([makeSigner(), makeSigner()]);
  server = await otaServer();
});
beforeEach(async () => {
  appId = await server.createOtaApp(signer);
});

const upload = async (content: string, app = appId) => {
  await server.upload(app, content);
  await server.upload(app, "png " + content);
};
/** Publishes one manifest signed with the app's key, after its changes. */
const publish = (manifest: Record<string, unknown>) => server.publish(appId, [signed(JSON.stringify(manifest), signer)]);

describe("who may publish", () => {
  it("only lets principals that manage this app change anything", async () => {
    const tokenFor = async (scopes: string[], appIds: string[]) =>
      (await server.call("/api/access/tokens", { method: "POST", body: { name: "t", scopes, appIds } })).body.secret as string;
    await upload("one");
    const update = signed(JSON.stringify(server.manifestOf(appId, "one")), signer);
    const elsewhere = await server.createOtaApp(signer, "Elsewhere");
    const attempts = [
      [null, 401],
      [await tokenFor(["read", "write", "sourcemaps"], [appId]), 403],
      [await tokenFor(["manage"], [elsewhere]), 404],
    ] as const;
    for (const [token, status] of attempts) {
      expect((await server.publish(appId, [update], token as string)).status).toBe(status);
      const base = `/api/apps/${appId}/ota`;
      expect((await server.call(base, { method: "PUT", body: { enabled: false }, token })).status).toBe(status);
      expect((await server.call(`${base}/assets/${sha256("x")}`, { method: "PUT", body: "x", token })).status).toBe(status);
    }
    expect(await server.idFor(appId)).toBe(204);
    expect((await server.publish(appId, [update], await tokenFor(["manage"], [appId]))).status).toBe(201);
    const { body } = await server.call(`/api/audit?action=ota.publish&appId=${appId}`);
    expect(body.entries[0].details).toMatchObject({ channel: "production", platforms: ["ios"], rollback: false });
  });
});

describe("a token that can only publish", () => {
  const create = async (scopes: string[], appIds: string[] | null) =>
    server.call("/api/access/tokens", { method: "POST", body: { name: "CI", scopes, appIds } });
  const secretFor = async (scopes: string[], appIds: string[]) => (await create(scopes, appIds)).body.secret as string;

  it("uploads, publishes, lists and reads updates of its app", async () => {
    const token = await secretFor(["ota"], [appId]);
    const base = `/api/apps/${appId}/ota`;
    const as = (path: string, init: { method?: string; body?: unknown } = {}) => server.call(base + path, { ...init, token });
    expect((await as("")).body).toMatchObject({ enabled: true, certificates: [{ keyId: "main" }] });
    const hashes = ["one", "png one"].map(sha256);
    expect((await as("/assets/missing", { method: "POST", body: { hashes } })).body).toEqual({ missing: hashes });
    for (const content of ["one", "png one"])
      expect((await as(`/assets/${sha256(content)}`, { method: "PUT", body: new TextEncoder().encode(content) })).status).toBe(
        200,
      );
    const manifest = server.manifestOf(appId, "one");
    expect((await server.publish(appId, [signed(JSON.stringify(manifest), signer)], token)).status).toBe(201);
    expect((await as("/updates")).body.updates).toMatchObject([{ id: manifest.id, current: true }]);
    expect((await as(`/updates/${manifest.id}`)).status).toBe(200);
  });

  it("cannot call any other admin route, not even for its app", async () => {
    const token = await secretFor(["ota"], [appId]);
    const allowed: string[] = [];
    for (const { method, path } of server.app.routes) {
      // Any signed-in caller may ask who it is, or for a route that does not exist.
      if (!path.startsWith("/api/") || path.startsWith("/api/auth/") || path === "/api/*") continue;
      // A valid route for its own app, with every other parameter made up.
      const url = path.replace(":appId", appId).replaceAll(/:\w+/g, "x");
      const { status } = await server.call(url, { method, ...(method === "GET" ? {} : { body: {} }), token });
      if (status !== 403) allowed.push(`${method} ${path}`);
    }
    expect(allowed.sort()).toEqual([
      // It can already pause and resume, so it can also stop Pulso from pausing. Approving that takes `manage`.
      "DELETE /api/apps/:appId/ota/policies/:channel",
      "GET /api/apps/:appId/ota",
      "GET /api/apps/:appId/ota/active",
      "GET /api/apps/:appId/ota/updates",
      "GET /api/apps/:appId/ota/updates/:id",
      "POST /api/apps/:appId/ota/assets/missing",
      "POST /api/apps/:appId/ota/updates",
      "PUT /api/apps/:appId/ota/assets/:hash",
      "PUT /api/apps/:appId/ota/updates/:id/rollout",
    ]);
    const { body } = await server.call("/api/auth/me", { token });
    expect(body).toMatchObject({ permissions: ["ota"], appIds: [appId] });
  });

  it("cannot turn updates off, change the certificate or trust another key", async () => {
    const token = await secretFor(["ota", "read", "write", "sourcemaps"], [appId]);
    const certificate = { keyId: "second", pem: other.pem };
    for (const body of [{ enabled: false }, { enabled: true, certificate }])
      expect((await server.call(`/api/apps/${appId}/ota`, { method: "PUT", body, token })).status).toBe(403);
    await upload("one");
    const forged = signed(JSON.stringify(server.manifestOf(appId, "one")), other, "second");
    expect((await server.publish(appId, [forged], token)).status).toBe(400);
    const settings = (await server.call(`/api/apps/${appId}/ota`, { token })).body;
    expect(settings).toMatchObject({ enabled: true, certificates: [{ keyId: "main" }] });
    expect(settings.certificates).toHaveLength(1);
  });

  it("does not reach other apps, and cannot be created for all of them", async () => {
    const elsewhere = await server.createOtaApp(signer, "Elsewhere");
    const token = await secretFor(["ota"], [appId]);
    await Promise.all([upload("one", elsewhere), upload("one")]);
    const update = signed(JSON.stringify(server.manifestOf(elsewhere, "one")), signer);
    expect((await server.publish(elsewhere, [update], token)).status).toBe(404);
    // The same manifest sent to its own app names files of the other one.
    expect((await server.publish(appId, [update], token)).status).toBe(400);
    for (const path of ["ota", "ota/updates"])
      expect((await server.call(`/api/apps/${elsewhere}/${path}`, { token })).status).toBe(404);
    expect(await server.idFor(elsewhere)).toBe(204);
    for (const appIds of [null, []]) {
      const { status, body } = await create(["read", "ota"], appIds);
      expect(status).toBe(400);
      expect(body.error).toContain("Choose the apps");
    }
  });

  it("is not something editors have", async () => {
    const invite = await server.call("/api/access/members", {
      method: "POST",
      body: { name: "Bea", email: "bea@example.invalid", role: "editor", appIds: null },
    });
    const body = JSON.stringify({ token: invite.body.invite, password: "a long enough password" });
    const headers = { "x-requested-with": "pulso" };
    const accepted = await server.app.request("/api/auth/accept", { method: "POST", headers, body });
    const cookie = accepted.headers.get("set-cookie")?.split(";")[0] ?? "";
    const as = (path: string, method: string) =>
      server.app.request(`/api/apps/${appId}/ota${path}`, {
        method,
        headers: { ...headers, cookie },
        ...(method === "GET" ? {} : { body: '{"updates":[]}' }),
      });
    expect((await as("/updates", "GET")).status).toBe(200);
    expect((await as("/updates", "POST")).status).toBe(403);
  });
});

describe("what may be published", () => {
  it("makes both platforms available together, or none", async () => {
    await Promise.all([upload("ios"), upload("android")]);
    const ios = server.manifestOf(appId, "ios");
    const android = server.manifestOf(appId, "android", { metadata: { channel: "production", platform: "android" } });
    // The second one fails inside the transaction, after the first was inserted.
    const clash = await server.publish(appId, [
      signed(JSON.stringify(ios), signer),
      signed(JSON.stringify({ ...android, id: ios.id }), signer),
    ]);
    expect(clash.status).toBe(409);
    expect(await server.idFor(appId)).toBe(204);
    expect((await server.app.request(new URL(ios.launchAsset.url).pathname)).status).toBe(404);

    const both = await server.publish(
      appId,
      [ios, android].map((m) => signed(JSON.stringify(m), signer)),
    );
    expect(both.status).toBe(201);
    expect(await server.idFor(appId)).toBe(ios.id);
    expect(await server.idFor(appId, { "expo-platform": "android" })).toBe(android.id);
  });

  it("needs every asset on the server first, from the same app", async () => {
    const elsewhere = await server.createOtaApp(signer, "Elsewhere");
    await upload("one", elsewhere);
    const manifest = server.manifestOf(appId, "one");
    const hashes = [sha256("one"), sha256("png one")];
    expect(await publish(manifest)).toMatchObject({ status: 409, body: { missing: hashes } });
    await server.upload(appId, "one");
    const { body } = await server.call(`/api/apps/${appId}/ota/assets/missing`, { method: "POST", body: { hashes } });
    expect(body).toEqual({ missing: [sha256("png one")] });
    expect((await publish(server.manifestOf(elsewhere, "one"))).body.error).toContain("must have a URL under");
  });

  it("refuses a manifest that the app's certificate cannot verify", async () => {
    await upload("one");
    const text = JSON.stringify(server.manifestOf(appId, "one"));
    const good = signed(text, signer);
    const errorOf = async (update: unknown) => {
      const { status, body } = await server.publish(appId, [update]);
      expect(status).toBe(400);
      return body.error as string;
    };
    expect(await errorOf(signed(text, other))).toContain("signature does not match");
    expect(await errorOf({ ...good, manifest: text.replace("Démo", "Demo") })).toContain("signature does not match");
    expect(await errorOf(signed(text, signer, "unknown"))).toContain("no certificate");
    expect(await errorOf({ manifest: text })).toContain("signature");
    expect(await server.idFor(appId)).toBe(204);
  });

  it("refuses unsafe or inconsistent manifests, even when they are signed", async () => {
    await upload("one");
    const manifest = server.manifestOf(appId, "one");
    const asset = manifest.assets[0]!;
    const withAsset = (change: Partial<typeof asset>) => ({ ...manifest, assets: [{ ...asset, ...change }] });
    const html = asset.url.replace(".png", ".html");
    const cases: [Record<string, unknown>, string][] = [
      [withAsset({ key: "../../escape" }), "assets.0.key"],
      [withAsset({ fileExtension: "./../x" }), "assets.0.fileExtension"],
      [withAsset({ fileExtension: undefined as any }), "assets.0.fileExtension"],
      [withAsset({ url: html, contentType: "text/html" }), "must have a URL under"],
      [withAsset({ url: `${asset.url}?x=1` }), "must have a URL under"],
      [withAsset({ url: asset.url.replace(PUBLIC_URL, "https://evil.example.invalid") }), "must have a URL under"],
      [withAsset({ contentType: "text/html" }), "must have the content type image/png"],
      [withAsset({ key: manifest.launchAsset.key }), "repeated"],
      [{ ...manifest, launchAsset: { ...asset, key: "other" } }, "launchAsset must be"],
      [{ ...manifest, id: "1" }, "id"],
      [{ ...manifest, runtimeVersion: "1.0\r\nx: y" }, "runtimeVersion"],
      [{ ...manifest, metadata: { channel: 'x", y="', platform: "ios" } }, "metadata.channel"],
      [{ ...manifest, metadata: { channel: "production", platform: "web" } }, "metadata.platform"],
      [{ ...manifest, createdAt: isoOf(server.clock.now + 3_600_000) }, "in the future"],
    ];
    for (const [changed, message] of cases) {
      const { status, body } = await publish(changed);
      expect(status).toBe(400);
      expect(body.error).toContain(message);
    }
    expect(await server.idFor(appId)).toBe(204);
  });

  it("refuses an update that apps would ignore because it is not newer", async () => {
    const current = await server.release(appId, signer, "one");
    await upload("two");
    const late = server.manifestOf(appId, "two", { createdAt: isoOf(server.clock.now - 1) });
    expect((await publish(late)).status).toBe(409);
    expect(await server.idFor(appId)).toBe(current);
    // Another channel has its own order.
    expect((await publish({ ...late, metadata: { channel: "beta", platform: "ios" } })).status).toBe(201);
  });

  it("only accepts a rollback to the same content and audience", async () => {
    const first = await server.release(appId, signer, "one");
    const second = await server.release(appId, signer, "two");
    server.clock.now += 1_000;
    const rollback = (content: string, rollbackOf: string) =>
      server.publish(appId, [{ ...signed(JSON.stringify(server.manifestOf(appId, content)), signer), rollbackOf }]);
    expect((await rollback("two", first)).status).toBe(400);
    expect((await rollback("one", "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10")).status).toBe(404);
    const { status, body } = await rollback("one", first);
    expect(status).toBe(201);
    expect(await server.idFor(appId)).toBe(body.updates[0].id);
    const list = (await server.call(`/api/apps/${appId}/ota/updates?limit=2`)).body;
    expect(list.updates.map((u: any) => [u.id, u.current, u.rollbackOf])).toEqual([
      [body.updates[0].id, true, first],
      [second, false, null],
    ]);
    const rest = (await server.call(`/api/apps/${appId}/ota/updates?limit=2&before=${list.next}`)).body;
    expect(rest).toMatchObject({ updates: [{ id: first, current: false }], next: null });
  });
});

describe("uploads and certificates", () => {
  it("refuses bytes that do not match their hash", async () => {
    const put = (hash: string, body: string) =>
      server.call(`/api/apps/${appId}/ota/assets/${hash}`, { method: "PUT", body: new TextEncoder().encode(body) });
    expect((await put(sha256("one"), "two")).status).toBe(400);
    expect((await put(sha256(""), "")).status).toBe(400);
    expect((await put("..%2F..%2Fescape", "x")).status).toBe(400);
    expect((await put(sha256("one"), "one")).status).toBe(200);
  });

  it("only takes public code signing certificates and never reuses the key ID of installed apps", async () => {
    const configure = (pem: string, keyId = "main") =>
      server.call(`/api/apps/${appId}/ota`, { method: "PUT", body: { enabled: true, certificate: { keyId, pem } } });
    expect((await configure(signer.pem + signer.privatePem)).body.error).toContain("private key");
    expect((await configure("nonsense")).status).toBe(400);
    expect((await configure((await makeSigner("serverAuth")).pem)).body.error).toContain("code signing");
    // Before the first update, a certificate made by mistake can still be replaced.
    expect((await configure(other.pem)).status).toBe(200);
    expect((await configure(signer.pem)).status).toBe(200);
    await server.release(appId, signer, "one");
    expect((await configure(other.pem)).status).toBe(409);
    const { body } = await configure(other.pem, "second");
    expect(body.certificates.map((c: any) => c.keyId)).toEqual(["main", "second"]);
    expect(JSON.stringify(body)).not.toContain("PRIVATE");
  });
});
