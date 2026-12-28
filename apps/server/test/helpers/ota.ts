// A publisher and a stock expo-updates client, reduced to what they send and check.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- signs like the CLI and verifies like the apps.
import { createHash, createPrivateKey, randomUUID, sign, verify, X509Certificate } from "node:crypto";
import { DateTime } from "effect";
import { createApp } from "../../src/app.ts";
import type { Config } from "../../src/config.ts";
import { type DB, openDb } from "../../src/db.ts";
import { nowMillis } from "../../src/util.ts";
import { tempDir } from "./native.ts";

export const ADMIN = "adm_test";
export const PUBLIC_URL = "https://pulso.example.invalid";

/** Makes a key and a certificate like `expo-updates codesigning:generate`, in a folder of its own. */
export const makeSigner = async (usage = "codeSigning") => {
  const dir = await tempDir("ota-key");
  const [key, certificate] = [`${dir}/private-key.pem`, `${dir}/certificate.pem`];
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${certificate} -days 3650 -subj /CN=Test -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,${usage}`.quiet();
  return { key, certificate, privatePem: await Bun.file(key).text(), pem: await Bun.file(certificate).text() };
};
/** A manifest's createdAt. */
export const isoOf = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
export type Signer = Awaited<ReturnType<typeof makeSigner>>;

export const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("base64url");
const md5 = (bytes: string) => createHash("md5").update(bytes).digest("hex");
export const signed = (manifest: string, signer: Signer, keyId = "main") => ({
  manifest,
  signature: {
    keyId,
    sig: sign("sha256", Buffer.from(manifest), createPrivateKey(signer.privatePem)).toString("base64"),
  },
});

/** A server with its own database and OTA folder. The clock only moves when a test moves it. */
export const otaServer = async (options: Partial<Config> & { db?: DB } = {}) => {
  const { db = openDb(":memory:"), ...config } = options;
  const otaDir = config.otaDir ?? (await tempDir("ota"));
  const clock = { now: nowMillis() };
  const app = createApp(db, { adminToken: ADMIN, publicUrl: PUBLIC_URL, now: () => clock.now, ...config, otaDir });
  const call = async (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) => {
    const { method = "GET", body, token = ADMIN } = init;
    const response = await app.request(path, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(body === undefined
        ? {}
        : { body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const createOtaApp = async (signer: Signer, name = "OTA") => {
    const { id } = (await call("/api/apps", { method: "POST", body: { name } })).body as { id: string };
    await call(`/api/apps/${id}/ota`, {
      method: "PUT",
      body: { enabled: true, certificate: { keyId: "main", pem: signer.pem } },
    });
    return id;
  };
  const upload = (appId: string, content: string) =>
    call(`/api/apps/${appId}/ota/assets/${sha256(content)}`, { method: "PUT", body: new TextEncoder().encode(content) });

  /** The manifest of an update whose bundle is `content`, with one image. */
  const manifestOf = (appId: string, content: string, over: Record<string, unknown> = {}) => {
    const url = (bytes: string, extension: string) => `${PUBLIC_URL}/v1/updates/${appId}/assets/${sha256(bytes)}.${extension}`;
    const image = "png " + content;
    return {
      id: randomUUID() as string,
      createdAt: isoOf(clock.now),
      runtimeVersion: "1.0.0",
      launchAsset: {
        hash: sha256(content),
        key: md5(content),
        contentType: "application/javascript",
        url: url(content, "js"),
      },
      assets: [{ hash: sha256(image), key: md5(image), contentType: "image/png", fileExtension: ".png", url: url(image, "png") }],
      metadata: { channel: "production", platform: "ios" },
      extra: { expoClient: { name: "Démo" } },
      ...over,
    };
  };
  const publish = (appId: string, updates: unknown[], token = ADMIN, percentage?: number) =>
    call(`/api/apps/${appId}/ota/updates`, {
      method: "POST",
      body: { updates, ...(percentage === undefined ? {} : { rollout: { percentage } }) },
      token,
    });

  /** Uploads and publishes one update, for everyone or for a percentage. Returns its ID. */
  const release = async (
    appId: string,
    signer: Signer,
    content: string,
    over: Record<string, unknown> = {},
    keyId = "main",
    percentage?: number,
  ) => {
    clock.now += 1_000;
    await upload(appId, content);
    await upload(appId, "png " + content);
    const manifest = manifestOf(appId, content, over);
    const { status, body } = await publish(appId, [signed(JSON.stringify(manifest), signer, keyId)], ADMIN, percentage);
    if (status !== 201) throw new Error(JSON.stringify(body));
    return manifest.id;
  };

  const ask = (appId: string, headers: Record<string, string | undefined> = {}) => {
    const all = {
      "expo-protocol-version": "1",
      "expo-platform": "ios",
      "expo-runtime-version": "1.0.0",
      "expo-channel-name": "production",
      accept: "multipart/mixed,application/expo+json,application/json",
      "expo-expect-signature": 'sig, keyid="main", alg="rsa-v1_5-sha256"',
      ...headers,
    };
    const sent = Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined);
    return app.request(`/v1/updates/${appId}`, { headers: Object.fromEntries(sent) });
  };
  /** The ID of the update that a build receives, or the status when there is none. */
  const idFor = async (appId: string, headers: Record<string, string | undefined> = {}) => {
    const response = await ask(appId, headers);
    return response.status === 200 ? (JSON.parse(readPart(response, await response.text()).body).id as string) : response.status;
  };
  return { app, db, otaDir, clock, call, createOtaApp, upload, manifestOf, publish, release, ask, idFor };
};
export type OtaServer = Awaited<ReturnType<typeof otaServer>>;

/** Reads a multipart answer with the delimiters that the iOS and Android clients look for. */
export const readPart = (response: Response, text: string) => {
  const boundary = /^multipart\/mixed; boundary=(\S+)$/.exec(response.headers.get("content-type") ?? "")?.[1];
  if (!boundary) throw new Error("Not a multipart answer");
  const [open, close] = [`--${boundary}\r\n`, `\r\n--${boundary}--\r\n`];
  if (!text.startsWith(open) || !text.endsWith(close)) throw new Error("Bad delimiters");
  const part = text.slice(open.length, -close.length);
  const split = part.indexOf("\r\n\r\n");
  const headers = new Headers(
    part
      .slice(0, split)
      .split("\r\n")
      .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()] as [string, string]),
  );
  return { headers, body: part.slice(split + 4) };
};

export const verifies = (body: string, header: string | null, pem: string) => {
  const sig = /sig="([^"]+)"/.exec(header ?? "")?.[1] ?? "";
  return verify("sha256", Buffer.from(body), new X509Certificate(pem).publicKey, Buffer.from(sig, "base64"));
};
