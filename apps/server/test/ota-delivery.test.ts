import { beforeAll, describe, expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import { negotiate, parseExpectSignature } from "../src/ota-protocol.ts";
import { makeSigner, otaServer, type OtaServer, readPart, sha256, type Signer, verifies } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";

let signer: Signer;
let other: Signer;
let server: OtaServer;
let appId: string;
beforeAll(async () => {
  [signer, other] = await Promise.all([makeSigner(), makeSigner()]);
  server = await otaServer();
  appId = await server.createOtaApp(signer);
});

describe("content negotiation", () => {
  it("orders the formats by weight and specificity", () => {
    expect(negotiate(undefined)[0]).toBe("multipart/mixed");
    expect(negotiate("application/expo+json;q=0.9, application/json;q=0.8, multipart/mixed")).toEqual([
      "multipart/mixed",
      "application/expo+json",
      "application/json",
    ]);
    expect(negotiate("application/*, multipart/mixed;q=0.5")[0]).toBe("application/expo+json");
    expect(negotiate("*/*, multipart/mixed;q=0")).toEqual(["application/expo+json", "application/json"]);
    expect(negotiate("text/html, application/json;q=x")).toEqual([]);
  });

  it("reads the signature dictionary, also with escapes, and refuses malformed ones", () => {
    expect(parseExpectSignature('sig, keyid="main", alg="rsa-v1_5-sha256"')).toEqual({ keyId: "main", alg: "rsa-v1_5-sha256" });
    expect(parseExpectSignature('sig=?1,keyid="a\\"b, c"')).toEqual({ keyId: 'a"b, c' });
    expect(parseExpectSignature("sig")).toEqual({});
    for (const header of ["", 'keyid="main', "sig;;", 'sig, , keyid="main"']) expect(parseExpectSignature(header)).toBeNull();
  });
});

describe("update requests", () => {
  it("answers 204 with the common headers when there is no update, and 406 to a JSON-only client", async () => {
    const empty = await server.createOtaApp(signer);
    const response = await server.ask(empty);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("expo-protocol-version")).toBe("1");
    expect(response.headers.get("expo-sfv-version")).toBe("0");
    expect(response.headers.get("expo-manifest-filters")).toBe('channel="production"');
    expect(response.headers.get("cache-control")).toBe("private, max-age=0");
    expect((await server.ask(empty, { accept: "application/json, multipart/mixed;q=0.1" })).status).toBe(204);
    expect((await server.ask(empty, { accept: "application/expo+json" })).status).toBe(406);
  });

  it("serves the signed bytes unchanged in every format", async () => {
    const id = await server.release(appId, signer, "bundle one");
    const response = await server.ask(appId);
    expect(response.status).toBe(200);
    expect(response.headers.get("expo-manifest-filters")).toBe('channel="production"');
    const { headers, body } = readPart(response, await response.text());
    expect(headers.get("content-disposition")).toBe('form-data; name="manifest"');
    expect(headers.get("content-type")).toStartWith("application/json");
    expect(headers.get("expo-signature")).toContain('keyid="main", alg="rsa-v1_5-sha256"');
    expect(verifies(body, headers.get("expo-signature"), signer.pem)).toBe(true);
    expect(JSON.parse(body)).toMatchObject({ id, extra: { expoClient: { name: "Démo" } } });

    for (const type of ["application/expo+json", "application/json"]) {
      const plain = await server.ask(appId, { accept: type });
      expect(plain.headers.get("content-type")).toStartWith(type);
      const text = await plain.text();
      expect(text).toBe(body);
      expect(verifies(text, plain.headers.get("expo-signature"), signer.pem)).toBe(true);
    }
    const unsigned = await server.ask(appId, { "expo-expect-signature": undefined });
    expect(readPart(unsigned, await unsigned.text()).headers.has("expo-signature")).toBe(false);
  });

  it("refuses what the protocol does not allow", async () => {
    const status = async (headers: Record<string, string | undefined>) => (await server.ask(appId, headers)).status;
    expect(await status({ "expo-platform": "web" })).toBe(400);
    expect(await status({ "expo-platform": undefined })).toBe(400);
    expect(await status({ "expo-runtime-version": undefined })).toBe(400);
    expect(await status({ "expo-channel-name": undefined })).toBe(400);
    expect(await status({ "expo-channel-name": 'x", y="' })).toBe(400);
    expect(await status({ "expo-expect-signature": 'sig, keyid="' })).toBe(400);
    expect(await status({ "expo-expect-signature": 'sig, alg="ed25519"' })).toBe(406);
    expect(await status({ "expo-protocol-version": "0" })).toBe(406);
    expect(await status({ accept: "text/html" })).toBe(406);
  });

  it("keeps apps, channels, platforms and runtime versions apart", async () => {
    const [a, b] = [await server.createOtaApp(signer, "A"), await server.createOtaApp(signer, "B")];
    const ios = await server.release(a, signer, "ios");
    const android = await server.release(a, signer, "android", { metadata: { channel: "production", platform: "android" } });
    const beta = await server.release(a, signer, "beta", { metadata: { channel: "beta", platform: "ios" } });
    const next = await server.release(a, signer, "next", { runtimeVersion: "2.0.0" });
    expect(await server.idFor(a)).toBe(ios);
    expect(await server.idFor(a, { "expo-platform": "android" })).toBe(android);
    expect(await server.idFor(a, { "expo-channel-name": "beta" })).toBe(beta);
    expect(await server.idFor(a, { "expo-runtime-version": "2.0.0" })).toBe(next);
    expect(await server.idFor(a, { "expo-channel-name": "Production" })).toBe(204);
    expect(await server.idFor(a, { "expo-runtime-version": "2.0" })).toBe(204);
    expect(await server.idFor(a, { "expo-platform": "android", "expo-channel-name": "beta" })).toBe(204);
    expect(await server.idFor(b)).toBe(204);
  });

  it("gives each build the newest update that its own key can verify", async () => {
    const id = await server.createOtaApp(signer, "Rotation");
    const certificate = { keyId: "second", pem: other.pem };
    await server.call(`/api/apps/${id}/ota`, { method: "PUT", body: { enabled: true, certificate } });
    const old = await server.release(id, signer, "old key");
    const fresh = await server.release(id, other, "new key", {}, "second");
    expect(await server.idFor(id)).toBe(old);
    expect(await server.idFor(id, { "expo-expect-signature": 'sig, keyid="second", alg="rsa-v1_5-sha256"' })).toBe(fresh);
    expect(await server.idFor(id, { "expo-expect-signature": 'sig, keyid="root", alg="rsa-v1_5-sha256"' })).toBe(204);
  });

  it("serves nothing until the app turns updates on, and nothing after it turns them off", async () => {
    const { id } = (await server.call("/api/apps", { method: "POST", body: { name: "Off" } })).body;
    expect((await server.ask(id)).status).toBe(404);
    expect((await server.ask("unknown")).status).toBe(404);
    expect((await server.upload(id, "early")).status).toBe(409);
    const refused = await server.call(`/api/apps/${id}/ota`, { method: "PUT", body: { enabled: true } });
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("certificate") } });

    const on = await server.createOtaApp(signer, "On");
    const update = await server.release(on, signer, "kept");
    const asset = `/v1/updates/${on}/assets/${sha256("kept")}.js`;
    await server.call(`/api/apps/${on}/ota`, { method: "PUT", body: { enabled: false } });
    expect((await server.ask(on)).status).toBe(404);
    expect((await server.app.request(asset)).status).toBe(404);
    await server.call(`/api/apps/${on}/ota`, { method: "PUT", body: { enabled: true } });
    expect(await server.idFor(on)).toBe(update);
    expect((await server.app.request(asset)).status).toBe(200);
  });
});

describe("assets", () => {
  it("serves immutable, inert files that match their hash, compressed when the client allows it", async () => {
    const id = await server.createOtaApp(signer, "Assets");
    const bundle = "var pulso = 1;\n".repeat(2_000);
    await server.release(id, signer, bundle);
    const url = `/v1/updates/${id}/assets/${sha256(bundle)}.js`;
    const plain = await server.app.request(url);
    expect(sha256(await plain.bytes())).toBe(sha256(bundle));
    expect(plain.headers.get("content-type")).toBe("application/javascript");
    expect(plain.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(plain.headers.get("x-content-type-options")).toBe("nosniff");
    expect(plain.headers.get("content-disposition")).toBe("attachment");
    expect(plain.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(plain.headers.has("content-encoding")).toBe(false);

    const gzip = await server.app.request(url, { headers: { "accept-encoding": "gzip, br;q=0" } });
    expect(gzip.headers.get("content-encoding")).toBe("gzip");
    expect(sha256(Bun.gunzipSync(await gzip.arrayBuffer()))).toBe(sha256(bundle));
    const br = await server.app.request(url, { headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("vary")).toBe("accept-encoding");
  });

  it("hides files that no published update of that app uses", async () => {
    const [a, b] = [await server.createOtaApp(signer, "A"), await server.createOtaApp(signer, "B")];
    await server.release(a, signer, "shared");
    await server.upload(b, "shared");
    const name = `${sha256("shared")}.js`;
    expect((await server.app.request(`/v1/updates/${a}/assets/${name}`)).status).toBe(200);
    expect((await server.app.request(`/v1/updates/${b}/assets/${name}`)).status).toBe(404);
    for (const bad of [`${sha256("shared")}.html`, sha256("shared"), "..%2f..%2fpulso.db", `${sha256("shared")}.constructor`])
      expect((await server.app.request(`/v1/updates/${a}/assets/${bad}`)).status).toBe(404);
  });

  it("keeps updates across restarts and removes an app's files with the app", async () => {
    const [dir, otaDir] = [await tempDir("ota-db"), await tempDir("ota-files")];
    const first = await otaServer({ db: openDb(`${dir}/pulso.db`), otaDir });
    const id = await first.createOtaApp(signer);
    const update = await first.release(id, signer, "durable");
    await first.app.dispose();
    first.db.close();

    const second = await otaServer({ db: openDb(`${dir}/pulso.db`), otaDir });
    expect(await second.idFor(id)).toBe(update);
    expect((await second.app.request(`/v1/updates/${id}/assets/${sha256("durable")}.js`)).status).toBe(200);
    const stored = () => [...new Bun.Glob("**/*").scanSync(otaDir)].length;
    expect(stored()).toBe(2);
    expect((await second.call(`/api/apps/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(stored()).toBe(0);
    second.db.close();
  });
});
