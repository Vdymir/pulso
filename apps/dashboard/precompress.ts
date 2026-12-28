import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);

/** Text that compresses well. Fonts and images are compressed already. The server knows the same list (dashboard.ts). */
const TEXT = /\.(?:css|html|js|json|svg)$/;
/** A copy must save at least a tenth to be worth the extra file. */
const WORTH_IT = 0.9;

/** Writes `<file>.br` and `<file>.gz` next to every text file in `dir`, at the highest levels: it runs once per build. */
export async function precompress(dir: string) {
  const files = (await readdir(dir, { recursive: true })).filter((name) => TEXT.test(name));
  await Promise.all(
    files.map(async (name) => {
      const path = join(dir, name);
      const bytes = await readFile(path);
      const copies = {
        ".br": await brotli(bytes, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength },
        }),
        ".gz": await gzipped(bytes, { level: 9 }),
      };
      for (const [extension, copy] of Object.entries(copies))
        if (copy.byteLength < bytes.byteLength * WORTH_IT) await writeFile(path + extension, copy);
    }),
  );
}

/** Compresses the build once Vite has written it, public files included. */
export const precompressed = (): Plugin => ({
  name: "pulso-precompress",
  apply: "build",
  writeBundle: { order: "post", sequential: true, handler: ({ dir }) => (dir ? precompress(dir) : undefined) },
});
