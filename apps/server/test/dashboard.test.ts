import { afterAll, beforeAll, expect, it } from "bun:test";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { BunHttpServer } from "@effect/platform-bun";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";
import { acceptedEncodings, dashboardLayer } from "../src/dashboard.ts";
import { tempDir } from "./helpers/native.ts";

const HTML = `<!doctype html><title>Pulso</title>${"<p>page</p>".repeat(50)}`;
const JS = "console.log('pulso');\n".repeat(200);
const ASSET = "/assets/index-abc123.js";
const IMMUTABLE = "public, max-age=31536000, immutable";

const start = (root: string) =>
  HttpRouter.toWebHandler(dashboardLayer(root).pipe(Layer.provide(BunHttpServer.layerHttpServices)), { disableLogger: true });
let web: ReturnType<typeof start>;
beforeAll(async () => {
  const root = await tempDir("dashboard");
  for (const [name, text] of [
    ["/index.html", HTML],
    [ASSET, JS],
  ] as const) {
    await Bun.write(root + name, text);
    await Bun.write(`${root}${name}.br`, brotliCompressSync(text));
    await Bun.write(`${root}${name}.gz`, gzipSync(text));
  }
  await Bun.write(`${root}/assets/font-abc123.woff2`, "a font");
  await Bun.write(`${root}/assets/tiny-abc123.js`, "1");
  web = start(root);
});
afterAll(() => web.dispose());

const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  web.handler(new Request(`http://localhost${path}`, { method, headers }));
const names = (header?: string) => acceptedEncodings(header).map((x) => x.name);

it("orders the encodings by the client's weights, then by size", () => {
  expect(names("gzip, deflate, br, zstd")).toEqual(["br", "gzip"]);
  expect(names("br;q=0.5, gzip;q=0.8")).toEqual(["gzip", "br"]);
  expect(names("GZIP , BR; Q=0")).toEqual(["gzip"]);
  expect(names("*")).toEqual(["br", "gzip"]);
  expect(names("*, br;q=0")).toEqual(["gzip"]);
  expect(names("x-gzip")).toEqual(["gzip"]);
  expect(names("identity, br;q=0.5")).toEqual([]);
  expect(names("br;q=nope, brotli")).toEqual([]);
  expect(names("")).toEqual([]);
  expect(names()).toEqual([]);
});

it("serves the copy that the client accepts, with the type of the original", async () => {
  const br = await get(ASSET, { "accept-encoding": "gzip, deflate, br" });
  expect(br.status).toBe(200);
  expect(br.headers.get("content-encoding")).toBe("br");
  expect(br.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(br.headers.get("vary")).toBe("accept-encoding");
  const packed = await br.bytes();
  expect(br.headers.get("content-length")).toBe(String(packed.byteLength));
  expect(packed).toEqual(new Uint8Array(brotliCompressSync(JS)));

  const gzip = await get(ASSET, { "accept-encoding": "gzip" });
  expect(gzip.headers.get("content-encoding")).toBe("gzip");
  expect(Buffer.from(Bun.gunzipSync(await gzip.arrayBuffer())).toString()).toBe(JS);

  const plain = await get(ASSET);
  expect(plain.headers.has("content-encoding")).toBe(false);
  expect(plain.headers.get("vary")).toBe("accept-encoding");
  expect(await plain.text()).toBe(JS);
});

it("serves a file without copies as it is", async () => {
  for (const [path, type] of [
    ["/assets/font-abc123.woff2", "font/woff2"],
    ["/assets/tiny-abc123.js", "text/javascript; charset=utf-8"],
  ] as const) {
    const res = await get(path, { "accept-encoding": "br" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(type);
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
    expect(res.headers.has("content-encoding")).toBe(false);
    expect(res.headers.has("vary")).toBe(false);
  }
});

it("caches hashed assets for good and has the page checked each time", async () => {
  for (const encoding of ["br", "gzip", "identity"]) {
    const headers = { "accept-encoding": encoding, accept: "text/html" };
    expect((await get(`${ASSET}?v=1`, headers)).headers.get("cache-control")).toBe(IMMUTABLE);
    for (const path of ["/", "/?utm=1", "/index.html", "/apps/some-route"]) {
      const page = await get(path, headers);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("no-cache");
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    }
  }
});

it("never lets a missing asset be cached", async () => {
  for (const path of ["/assets/index-gone.js", "/assets/index-gone.js.br", "/assets/..%2f..%2fsecret.js", "/missing.svg"]) {
    const res = await get(path, { "accept-encoding": "br", accept: "*/*" });
    expect(res.status).toBe(404);
    expect(res.headers.has("cache-control")).toBe(false);
  }
});

it("gives each copy its own ETag and answers 304 only to that one", async () => {
  const tags = new Map<string, string>();
  for (const encoding of ["br", "gzip", "identity"])
    tags.set(encoding, (await get("/", { "accept-encoding": encoding })).headers.get("etag")!);
  expect(new Set(tags.values()).size).toBe(3);

  const same = await get("/", { "accept-encoding": "br", "if-none-match": tags.get("br")! });
  expect(same.status).toBe(304);
  expect(await same.text()).toBe("");
  expect(same.headers.get("vary")).toBe("accept-encoding");
  expect(same.headers.get("cache-control")).toBe("no-cache");
  expect(same.headers.get("etag")).toBe(tags.get("br")!);
  expect((await get("/", { "accept-encoding": "br", "if-none-match": tags.get("gzip")! })).status).toBe(200);
});

it("answers HEAD and ranges about the copy it chose", async () => {
  const size = brotliCompressSync(JS).byteLength;
  const head = await get(ASSET, { "accept-encoding": "br" }, "HEAD");
  expect(head.headers.get("content-encoding")).toBe("br");
  expect(head.headers.get("content-length")).toBe(String(size));

  const part = await get(ASSET, { "accept-encoding": "br", range: "bytes=0-3" });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-encoding")).toBe("br");
  expect(part.headers.get("content-range")).toBe(`bytes 0-3/${size}`);
  expect(await part.bytes()).toEqual(new Uint8Array(brotliCompressSync(JS).subarray(0, 4)));
});
