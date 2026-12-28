// The published CLI against a server on a local port, and Expo projects for it to publish.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the bundle has a SHA-1 inside, like the ones of Hermes.
import { createHash } from "node:crypto";
import { expect } from "bun:test";
import { tempDir } from "./native.ts";
import { ADMIN, otaServer, PUBLIC_URL, type Signer } from "./ota.ts";

const CLI = new URL("../../../../packages/cli/index.js", import.meta.url).pathname;
const IMAGE = "an image";
/** Metro names each asset after the MD5 of its content. */
export const MD5 = createHash("md5").update(IMAGE).digest("hex");

/** Bytecode as Hermes writes it: a header with the length of the file, and the SHA-1 of everything before it at the end. */
export const hermes = (content: string) => {
  const header = Buffer.alloc(128);
  header.write("c61fbc03c103191f", "hex");
  header.writeUInt32LE(header.length + Buffer.byteLength(content) + 20, 32);
  const body = Buffer.concat([header, Buffer.from(content)]);
  return Buffer.concat([body, createHash("sha1").update(body).digest()]);
};
export const SOURCE_MAP = JSON.stringify({ version: 3, sources: ["App.tsx"], names: [], mappings: "AAAA" });

/**
 * A project with an export, and stand-ins for the two Expo commands that the CLI runs. Their output has the shape
 * that SDK 58 prints, with the .env notice that can come before it.
 */
export const makeProject = async (
  appId: string,
  signer: Signer,
  options: { bundle?: string; assetPath?: string; updates?: Record<string, unknown> } = {},
) => {
  const dir = await tempDir("ota-project");
  const write = (path: string, content: string | Uint8Array) => Bun.write(`${dir}/${path}`, content, { createPath: true });
  const updates = {
    url: `${PUBLIC_URL}/v1/updates/${appId}`,
    codeSigningCertificate: "./certs/certificate.pem",
    requestHeaders: { "expo-channel-name": "production" },
    codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" },
    ...options.updates,
  };
  const setBundle = async (bundle: string) => {
    for (const platform of ["ios", "android"]) {
      await write(`dist/_expo/${platform}.hbc`, hermes(`${platform} ${bundle}`));
      await write(`dist/_expo/${platform}.hbc.map`, SOURCE_MAP);
    }
  };
  await Promise.all([
    write("package.json", '{"name":"demo"}'),
    write("certs/certificate.pem", signer.pem),
    write(`dist/assets/${MD5}`, IMAGE),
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
       console.log(JSON.stringify(process.argv.includes("public") ? config : { ...config, platforms: ["ios", "android"], updates }));`,
    ),
    write("node_modules/expo-updates/package.json", '{"name":"expo-updates","bin":{"expo-updates":"cli.cjs"}}'),
    write(
      "node_modules/expo-updates/cli.cjs",
      'console.log(JSON.stringify({ runtimeVersion: "1.0.0-" + process.argv.at(-1) }));',
    ),
  ]);
  return { dir, setBundle, write };
};

/** Starts the server that the CLI talks to. Call `stop` at the end. */
export const startCli = async () => {
  const server = await otaServer({ now: Date.now });
  /** Requests that change something, as "METHOD path". */
  const writes: string[] = [];
  /** Set by a test to answer a request in the server's place. */
  const answers: { intercept: ((path: string) => Promise<Response> | null) | null } = { intercept: null };
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const { pathname, search } = new URL(req.url);
      if (req.method !== "GET" && !pathname.endsWith("/missing")) writes.push(`${req.method} ${pathname}`);
      const body = await req.arrayBuffer();
      expect(Buffer.from(body).includes("PRIVATE KEY")).toBe(false);
      const headers = req.headers;
      return answers.intercept?.(pathname) ?? server.app.request(pathname + search, { method: req.method, headers, body });
    },
  });
  const endpoint = `http://127.0.0.1:${http.port}`;
  /** Runs `pulso ota` as a user would. */
  const spawn = async (args: string[], env: Record<string, string> = {}) => {
    const proc = Bun.spawn(["bun", CLI, "ota", ...args], {
      env: { ...process.env, NODE_ENV: "", PULSO_API_TOKEN: ADMIN, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err };
  };
  const run = (command: string, appId: string, args: string[], token = ADMIN, env: Record<string, string> = {}) =>
    spawn([command, "--endpoint", endpoint, "--app", appId, ...args], { ...env, PULSO_API_TOKEN: token });
  return { server, writes, answers, spawn, run, stop: () => http.stop(true) };
};
export type CliServer = Awaited<ReturnType<typeof startCli>>;
