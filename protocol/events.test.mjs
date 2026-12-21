import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generate, isReservedEvent, reservedWarnings } from "./events.mjs";

const script = fileURLToPath(new URL("./events.mjs", import.meta.url));
const here = dirname(script);
test("reject invalid source identifiers and unsupported types", () => {
  for (const invalid of [{ "bad-name": {} }, { ok: { 'x"': "string" } }, { ok: { x: "object" } }, { ok: [] }])
    assert.throws(() => generate(invalid));
});
test("preserve wire keys and prefix reserved parameter names", () => {
  for (const text of Object.values(generate({ open: { class: "number" } }))) {
    assert.match(text, /"open"/);
    assert.match(text, /"class"/);
    assert.match(text, /p_class/);
  }
});
test("flag reserved events, dropped props and incompatible types without changing the output", () => {
  const plan = { campaign_open: { source: "string", url: "string" }, app_installed: { version: "number" }, ok: { a: "number" } };
  const warnings = reservedWarnings(plan);
  assert.equal(warnings.length, 4);
  assert.match(warnings[0], /^campaign_open: reserved for campaign attribution, which SDKs send with trackCampaign\. Ingest/);
  assert.match(warnings[1], /^campaign_open\.url: dropped at ingest/);
  assert.match(warnings[2], /^app_installed: reserved for lifecycle autocapture/);
  assert.match(warnings[3], /^app_installed\.version: ingest keeps only string values, so a number is dropped/);
  // camelCase props are invalid plan names: the generator rejects them and the warning says a plan cannot declare them.
  const camel = reservedWarnings({ app_opened: { fromBackground: "string" } });
  assert.equal(camel.length, 1);
  assert.match(camel[0], /A plan cannot declare fromBackground\./);
  assert.throws(() => generate({ app_opened: { fromBackground: "boolean" } }));
  assert.deepEqual(reservedWarnings({ app_backgrounded: { screen: "string" } }).length, 2);
  for (const clean of [{ purchase_completed: { price: "number" } }, [], null, "x"]) assert.deepEqual(reservedWarnings(clean), []);
  assert.ok(isReservedEvent("element_clicked") && !isReservedEvent("toString") && !isReservedEvent("screen"));
});
test("print warnings and fail only with --strict", () => {
  const dir = mkdtempSync(join(tmpdir(), "pulso-events-"));
  const plan = join(dir, "events.json");
  writeFileSync(plan, JSON.stringify({ campaign_open: { source: "string" } }));
  const run = (...args) => spawnSync(process.execPath, [script, plan, join(dir, "out"), ...args], { encoding: "utf8" });
  const loose = run();
  assert.equal(loose.status, 0);
  assert.match(loose.stderr, /warning: campaign_open: reserved/);
  assert.equal(readFileSync(join(dir, "out/events.ts"), "utf8"), generate({ campaign_open: { source: "string" } })["events.ts"]);
  const strict = run("--strict", "--check");
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /--strict treats them as errors/);
  const repo = spawnSync(process.execPath, [script, "--check", "--strict"], { encoding: "utf8", cwd: join(here, "..") });
  assert.equal(repo.status, 0);
  assert.equal(repo.stderr, "");
});
