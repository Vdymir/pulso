import { expect, it } from "bun:test";
import { createPulso, memoryStorage } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const FLAGS_KEY = "pulso:pk_test_123:flags";

it("keeps only values a server may serve, in memory and in the cache", async () => {
  const storage = memoryStorage();
  // 1e999 parses to Infinity, which no flag may be.
  const { fetch } = fakeServer(() => ({
    text: '{"flags":{"ok":true,"mode":"dark","huge":1e999,"bad":{"x":1},"list":[1],"zero":0},"etag":"abc"}',
  }));
  const pulso = createPulso(options({ storage, fetch, defaults: { ok: false } }));
  await pulso.refreshFlags();
  expect(pulso.getFlags()).toEqual({ ok: true, mode: "dark", zero: 0 });
  expect(pulso.getFlag("bad")).toBeUndefined();
  expect(pulso.getAssignment("bad")).toBeUndefined();
  const cached = JSON.parse(storage.getItem(FLAGS_KEY) as string);
  expect(cached.flags).toEqual({ ok: true, mode: "dark", zero: 0 });
  expect(cached.etag).toBe("abc");
  pulso.close();
});

it("restores only valid values and ETags from a poisoned cache", async () => {
  const storage = memoryStorage();
  const good = fakeServer(() => ({ json: { flags: { ok: true }, etag: "old" } }));
  const seed = createPulso(options({ storage, fetch: good.fetch, defaults: { ok: false } }));
  await seed.refreshFlags();
  seed.close();
  const cached = JSON.parse(storage.getItem(FLAGS_KEY) as string);
  const poisoned =
    '{"flags":{"ok":true,"mode":"dark","limit":3,"huge":1e999,"bad":{"x":1},"list":[1]},' +
    `"etag":"${"e".repeat(100)}","fetchedAt":${cached.fetchedAt},"ctx":${JSON.stringify(cached.ctx)}}`;
  await storage.setItem(FLAGS_KEY, poisoned);
  const { fetch, calls } = fakeServer(() => "network-error");
  const pulso = createPulso(options({ storage, fetch, defaults: { ok: false } }));
  await pulso.ready;
  expect(pulso.getFlags()).toEqual({ ok: true, mode: "dark", limit: 3 });
  expect(pulso.getFlag("ok")).toBe(true);
  expect(pulso.getFlag("bad")).toBeUndefined();
  await pulso.refreshFlags();
  expect(calls[0]?.body.etag).toBeUndefined();
  pulso.close();
});

it("falls back to defaults for a cache that cannot be read", async () => {
  const storage = memoryStorage();
  await storage.setItem(FLAGS_KEY, "not json");
  const broken = fakeServer(() => "network-error");
  const pulso = createPulso(options({ storage, fetch: broken.fetch, defaults: { ok: false } }));
  await pulso.ready;
  expect(pulso.getFlag("ok")).toBe(false);
  pulso.close();
});

it("sends the stored ETag back and ignores one that cannot be a server ETag", async () => {
  let reply: { json: unknown } = { json: { flags: { a: true }, etag: "e".repeat(100) } };
  const { fetch, calls } = fakeServer(() => reply);
  const pulso = createPulso(options({ fetch, defaults: {} }));
  await pulso.refreshFlags();
  await pulso.refreshFlags();
  expect(calls[1]?.body.etag).toBeUndefined();
  reply = { json: { flags: { a: true }, etag: "abc123" } };
  await pulso.refreshFlags();
  reply = { json: { notModified: true } };
  await pulso.refreshFlags();
  expect(calls[3]?.body.etag).toBe("abc123");
  expect(pulso.getFlag("a")).toBe(true);
  pulso.close();
});

it("keeps the last good values when the server fails", async () => {
  let good = true;
  const { fetch } = fakeServer(() => (good ? { json: { flags: { a: true }, etag: "abc" } } : "network-error"));
  const pulso = createPulso(options({ fetch, defaults: { a: false } }));
  await pulso.refreshFlags();
  expect(pulso.getFlag("a")).toBe(true);
  good = false;
  await pulso.refreshFlags();
  expect(pulso.getFlag("a")).toBe(true);
  pulso.close();
});
