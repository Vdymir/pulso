import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { makeSigner, otaServer, type OtaServer, type Signer } from "./helpers/ota.ts";

const HOUR = 3_600_000;
let signer: Signer;
let other: Signer;
let server: OtaServer;
let appId: string;
beforeAll(async () => {
  [signer, other] = await Promise.all([makeSigner(), makeSigner()]);
  server = await otaServer();
});
beforeEach(async () => {
  appId = await server.createOtaApp(signer);
});

const get = async (path: string, app = appId) => (await server.call(`/api/apps/${app}/ota/${path}`)).body;
const audience = (channel: string, platform: string, runtimeVersion = "1.0.0") => ({
  metadata: { channel, platform },
  runtimeVersion,
});

describe("active updates", () => {
  it("are the newest of every channel, platform and runtime version", async () => {
    await server.release(appId, signer, "old");
    const ios = await server.release(appId, signer, "new");
    const android = await server.release(appId, signer, "android", audience("production", "android"));
    const beta = await server.release(appId, signer, "beta", audience("beta", "ios"));
    const next = await server.release(appId, signer, "next", audience("production", "ios", "2.0.0"));
    const { updates } = await get("active");
    expect(updates.map((u: any) => [u.id, u.current])).toEqual([next, beta, android, ios].map((id) => [id, true]));
    expect(updates[0]).not.toHaveProperty("manifest");
    expect((await get("active", await server.createOtaApp(signer, "Elsewhere"))).updates).toEqual([]);
  });

  it("include what builds with an older key still receive", async () => {
    const old = await server.release(appId, signer, "one");
    await server.call(`/api/apps/${appId}/ota`, {
      method: "PUT",
      body: { enabled: true, certificate: { keyId: "second", pem: other.pem } },
    });
    const now = await server.release(appId, other, "two", {}, "second");
    const { updates } = await get("active");
    expect(updates.map((u: any) => [u.id, u.keyId, u.current])).toEqual([
      [now, "second", true],
      [old, "main", false],
    ]);
    // The same answer that the builds get.
    expect(await server.idFor(appId, { "expo-expect-signature": 'sig, keyid="main"' })).toBe(old);
    expect(await server.idFor(appId, { "expo-expect-signature": 'sig, keyid="second"' })).toBe(now);
  });
});

describe("adoption", () => {
  /** One measurement from inside the app, as the Pulso SDK sends it. */
  const measure = async (user: string, platform: string, updateId: string | undefined, hoursAgo = 1) => {
    const { key } = server.db.prepare("SELECT public_key AS key FROM apps WHERE id = ?").get(appId) as { key: string };
    const event = {
      id: `${user}-${platform}-${updateId}-${hoursAgo}`,
      kind: "perf",
      name: "app.start",
      unit: "ms",
      value: 100,
      ts: server.clock.now - hoursAgo * HOUR,
      anonymousId: user,
      ctx: { platform, ...(updateId ? { updateId } : {}) },
    };
    const response = await server.app.request(`/v1/ingest?key=${key}`, {
      method: "POST",
      body: JSON.stringify({ events: [event] }),
    });
    expect(await response.json()).toMatchObject({ rejected: 0 });
  };

  it("counts people by the update they ran last", async () => {
    const one = await server.release(appId, signer, "one");
    const two = await server.release(appId, signer, "two");
    await measure("ana", "ios", one, 5);
    await measure("ana", "ios", two.toUpperCase(), 1);
    await measure("bea", "ios", one, 3);
    await measure("bea", "ios", one, 2);
    // The embedded bundle, an update published elsewhere and another platform.
    await measure("cris", "ios", undefined);
    await measure("dani", "ios", "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10");
    await measure("eli", "android", one);
    await measure("fran", "web", one);
    const { platforms } = await get("adoption?days=7");
    expect(platforms).toEqual([
      {
        platform: "ios",
        users: 4,
        updates: expect.arrayContaining([
          { id: one, users: 1, lastSeen: server.clock.now - 2 * HOUR },
          { id: two, users: 1, lastSeen: server.clock.now - HOUR },
        ]),
      },
      { platform: "android", users: 1, updates: [] },
    ]);
    expect(platforms[0].updates).toHaveLength(2);
  });

  it("never comes from requests or downloads", async () => {
    await server.release(appId, signer, "one");
    for (let i = 0; i < 5; i++) await (await server.ask(appId, { "eas-client-id": `device-${i}` })).text();
    expect(await get("adoption?days=7")).toEqual({ platforms: [] });
  });
});
