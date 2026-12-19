import { createPulso, memoryStorage } from "./dist/index.js";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

// Está fuera de la medición de inicio. Sigue sólo las importaciones estáticas del núcleo.
const seen = new Map();
function visit(name) {
  if (seen.has(name)) return;
  const source = readFileSync(new URL("./dist/" + name, import.meta.url), "utf8");
  seen.set(name, source);
  for (const match of source.matchAll(/from "\.\/([^"]+\.js)"/g)) visit(match[1]);
}
visit("index.js");
const create = () =>
  createPulso({
    publicKey: "pk_bench",
    endpoint: "https://example.invalid",
    storage: memoryStorage(),
    refreshIntervalMs: 0,
    captureUnhandled: false,
    fetch: async () => Response.json({ flags: {} }),
  });
const startup = [],
  track = [];
for (let round = 0; round < 51; round++) {
  const start = performance.now(),
    c = create(),
    elapsed = performance.now() - start;
  await c.refreshFlags();
  const before = performance.now();
  for (let i = 0; i < 200; i++) c.track("view", { source: "home", position: i });
  const mean = (performance.now() - before) / 200;
  if (round) {
    startup.push(elapsed);
    track.push(mean);
  }
  await c.flush();
  c.close();
}
const median = (a) => a.sort((a, b) => a - b)[Math.floor(a.length / 2)];
global.gc();
const baseline = process.memoryUsage().heapUsed;
const sample = create();
await sample.refreshFlags();
for (let i = 0; i < 200; i++) sample.track("view", { source: "home", position: i });
global.gc();
const heap = process.memoryUsage().heapUsed - baseline;
sample.close();
console.log({
  node: process.version,
  medianInitMs: median(startup),
  medianTrackMs: median(track),
  heapDeltaBytesWith200Events: heap,
  unminifiedCoreGzipBytes: gzipSync([...seen.values()].join("\n")).length,
});
