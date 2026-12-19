import { test } from "bun:test";
import assert from "node:assert/strict";
import { generate } from "./events.mjs";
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
