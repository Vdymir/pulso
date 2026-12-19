import { build } from "vite";
import { gzipSync } from "node:zlib";
const result = await build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    minify: true,
    lib: { entry: "../../packages/sdk/dist/index.js", formats: ["es"], fileName: "pulso" },
  },
});
const chunks = result[0].output.filter((f) => f.type === "chunk");
const initial = new Set();
function visit(file) {
  if (initial.has(file)) return;
  initial.add(file);
  for (const name of file.imports) visit(chunks.find((c) => c.fileName === name));
}
visit(chunks.find((c) => c.isEntry));
const bytes = (chunks) => [...chunks].reduce((total, c) => total + gzipSync(c.code).length, 0);
console.log({ initialGzipBytes: bytes(initial), deferredGzipBytes: bytes(chunks) - bytes(initial) });
