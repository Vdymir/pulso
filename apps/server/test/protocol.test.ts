import { it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { contracts } from "../src/protocol.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
const fixture = (kind: string, name: string) =>
  JSON.parse(readFileSync(new URL("../../../protocol/fixtures/" + kind + "/" + name + ".json", import.meta.url), "utf8"));
for (const name of ["batch", "feedback", "flags"] as const) {
  it("checks shared " + name + " examples", () => {
    expect(contracts[name].safeParse(fixture("valid", name)).success).toBe(true);
    expect(contracts[name].safeParse(fixture("invalid", name)).success).toBe(false);
  });
}
it("accepts all event kinds and counts invalid rows independently", async () => {
  const db = openDb(":memory:");
  const app = createApp(db, { adminToken: "test", publicUrl: "http://localhost" });
  const result = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: "Bearer test" },
    body: '{"name":"Conformance"}',
  });
  const { publicKey } = (await result.json()) as { publicKey: string };
  const batch = fixture("valid", "batch");
  batch.events.push(...fixture("invalid", "batch").events);
  const resp = await app.request("/v1/ingest?key=" + publicKey, { method: "POST", body: JSON.stringify(batch) });
  expect(await resp.json()).toEqual({ accepted: 8, rejected: 3 });
  const rows = db.prepare("SELECT name,accepted,rejected FROM sdk_health").all();
  expect(rows).toEqual([{ name: "pulso-test", accepted: 8, rejected: 3 }]);
  db.close();
});
