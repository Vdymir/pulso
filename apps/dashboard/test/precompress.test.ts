import { afterEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { precompress } from "../precompress.ts";

let dir = "";
afterEach(() => rm(dir, { recursive: true, force: true }));

it("writes both copies of the text files that get clearly smaller, and of nothing else", async () => {
  dir = await mkdtemp(join(tmpdir(), "pulso-precompress-"));
  await mkdir(join(dir, "assets"));
  const text = "export const answer = 42;\n".repeat(100);
  for (const name of ["index.html", "assets/index-abc.js", "assets/font-abc.woff2"]) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "assets/tiny-abc.js"), "1");

  await precompress(dir);

  expect((await readdir(dir)).sort()).toEqual(["assets", "index.html", "index.html.br", "index.html.gz"]);
  expect((await readdir(join(dir, "assets"))).sort()).toEqual([
    "font-abc.woff2",
    "index-abc.js",
    "index-abc.js.br",
    "index-abc.js.gz",
    "tiny-abc.js",
  ]);
  const path = join(dir, "assets/index-abc.js");
  expect(brotliDecompressSync(await readFile(`${path}.br`)).toString()).toBe(text);
  expect(gunzipSync(await readFile(`${path}.gz`)).toString()).toBe(text);
});
