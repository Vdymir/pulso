import { beforeEach, describe, expect, it } from "bun:test";
import { RESERVED_EVENTS, RESERVED_VALUE_MAX, isReservedEvent, reservedWarnings } from "../../../protocol/reserved.mjs";
import { createApp } from "../src/app.ts";
import { CAMPAIGN_EVENT, CAMPAIGN_FIELDS, CAMPAIGN_VALUE_MAX } from "../src/attribution.ts";
import { AUTOCAPTURE_EVENTS, AUTOCAPTURE_VALUE_MAX } from "../src/autocapture.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

// The shared catalog in protocol/reserved.mjs must describe exactly what ingest does with reserved track events.
const ADMIN = "adm_test";
let app: ReturnType<typeof createApp>;
let db: DB;
let key: string;

const ingest = async (name: string, props: Record<string, unknown>) => {
  const res = await app.request(`/v1/ingest?key=${key}`, {
    method: "POST",
    body: JSON.stringify({ events: [{ id: shortId(), ts: nowMillis(), anonymousId: "a1", kind: "track", name, props }] }),
  });
  expect(res.status).toBe(200);
  const row = db.prepare("SELECT props FROM events WHERE name = ? ORDER BY rowid DESC").get(name) as { props: string | null };
  return JSON.parse(row.props ?? "null") as Record<string, unknown>;
};
/** A valid value of each type and one of another type, which ingest must drop. */
const valid = { string: " plain value ", number: 7, boolean: true } as const;
const wrong = { string: 7, number: "7", boolean: "true" } as const;

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Reserved" }),
  });
  key = ((await res.json()) as { publicKey: string }).publicKey;
});

describe("reserved event catalog", () => {
  it("lists campaign_open and every autocapture event with the server's props and types", () => {
    const server = {
      ...AUTOCAPTURE_EVENTS,
      [CAMPAIGN_EVENT]: Object.fromEntries(CAMPAIGN_FIELDS.map((field) => [field, "string" as const])),
    };
    expect(Object.fromEntries(Object.entries(RESERVED_EVENTS).map(([name, e]) => [name, e.props]))).toEqual(server);
    expect(RESERVED_VALUE_MAX).toBe(AUTOCAPTURE_VALUE_MAX);
    expect(RESERVED_VALUE_MAX).toBe(CAMPAIGN_VALUE_MAX);
    for (const name of Object.keys(server)) expect(isReservedEvent(name)).toBe(true);
    for (const name of ["screen", "purchase_completed", "constructor", "__proto__"]) expect(isReservedEvent(name)).toBe(false);
  });

  it("matches what ingest keeps: listed props of the listed type, nothing else", async () => {
    for (const [name, { props }] of Object.entries(RESERVED_EVENTS)) {
      const sent = Object.fromEntries(Object.entries(props).map(([k, type]) => [k, valid[type]]));
      const kept = Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
      expect(await ingest(name, { ...sent, extra_prop: "x", url: "https://example.invalid" })).toEqual(kept);
      const mistyped = Object.fromEntries(Object.entries(props).map(([k, type]) => [k, wrong[type]]));
      expect(await ingest(name, mistyped)).toEqual({});
      // The warnings name exactly the props ingest drops, except camelCase ones a plan cannot declare.
      const plan = { [name]: { ...Object.fromEntries(Object.keys(props).map((k) => [k, "number"])), extra_prop: "string" } };
      const warnings = reservedWarnings(plan);
      expect(warnings[0]).toStartWith(`${name}: reserved for `);
      expect(warnings.slice(1).map((w) => w.split(":")[0])).toEqual([
        ...Object.keys(props)
          .filter((k) => /^[a-z][a-z0-9_]*$/.test(k) && props[k] !== "number")
          .map((k) => `${name}.${k}`),
        `${name}.extra_prop`,
      ]);
    }
  });

  it("leaves other events untouched", async () => {
    expect(await ingest("my_campaign_open", { source: "ads", url: "https://example.invalid", n: 1 })).toEqual({
      source: "ads",
      url: "https://example.invalid",
      n: 1,
    });
  });
});
