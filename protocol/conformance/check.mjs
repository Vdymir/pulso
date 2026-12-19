// Validate actual SDK request bodies captured by each platform's test transport.
import { contracts } from "../../apps/server/src/protocol.ts";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const expected = JSON.parse(readFileSync(new URL("../fixtures/valid/batch.json", import.meta.url))).events[0];
if (!process.argv[2]) throw Error("Pass one or more captured batch files");
for (const path of process.argv.slice(2)) {
  const batch = contracts.batch.parse(JSON.parse(readFileSync(path, "utf8")));
  assert.ok(batch.sdk);
  const event = batch.events.find((e) => e.kind === "track" && e.name === expected.name);
  assert.deepEqual(event?.props, expected.props);
  assert.equal(new Set(batch.events.map((e) => e.id)).size, batch.events.length);
  console.log(batch.sdk.name, "passed");
}
