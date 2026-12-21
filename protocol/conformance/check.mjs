// Validate actual SDK request bodies captured by each platform's test transport.
// Each argument is a batch capture (POST /v1/ingest). When `<capture>.surveys` exists, its survey requests are
// checked too (see surveys.mjs).
import { contracts } from "../../apps/server/src/protocol.ts";
import { existsSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { checkSurveys } from "./surveys.mjs";
const expected = JSON.parse(readFileSync(new URL("../fixtures/valid/batch.json", import.meta.url))).events[0];
if (!process.argv[2]) throw Error("Pass one or more captured batch files");
for (const path of process.argv.slice(2)) {
  const batch = contracts.batch.parse(JSON.parse(readFileSync(path, "utf8")));
  assert.ok(batch.sdk);
  const event = batch.events.find((e) => e.kind === "track" && e.name === expected.name);
  assert.deepEqual(event?.props, expected.props);
  assert.equal(new Set(batch.events.map((e) => e.id)).size, batch.events.length);
  console.log(batch.sdk.name, "passed");
  if (existsSync(path + ".surveys")) checkSurveys(JSON.parse(readFileSync(path + ".surveys", "utf8")), batch.sdk.name);
}
