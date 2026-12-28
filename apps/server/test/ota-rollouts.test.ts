import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { isOffered } from "../src/ota-rollouts.ts";
import {
  ADMIN,
  makeSigner,
  otaServer,
  type OtaServer,
  PUBLIC_URL,
  readPart,
  signed,
  type Signer,
  verifies,
} from "./helpers/ota.ts";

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

/** The same installations in every run, with IDs like the ones of expo-updates. */
const devices = Array.from({ length: 400 }, (_, i) => {
  const hex = new Bun.CryptoHasher("md5").update(`device ${i}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
});
const as = (device: string, headers: Record<string, string> = {}) => server.idFor(appId, { "eas-client-id": device, ...headers });
/** An installation inside, and another outside, of a percentage of an update. */
const inside = (id: string, percentage: number) => devices.find((d) => isOffered(id, d, percentage))!;
const outside = (id: string, percentage: number) => devices.find((d) => !isOffered(id, d, percentage))!;

const rollOut = (content: string, percentage: number, over: Record<string, unknown> = {}, by = signer, keyId = "main") =>
  server.release(appId, by, content, over, keyId, percentage);
const change = (id: string, body: Record<string, unknown>, token = ADMIN) =>
  server.call(`/api/apps/${appId}/ota/updates/${id}/rollout`, { method: "PUT", body, token });
const get = async (path: string) => (await server.call(`/api/apps/${appId}/ota/${path}`)).body;
const audience = (channel: string, platform: string, runtimeVersion = "1.0.0") => ({
  metadata: { channel, platform },
  runtimeVersion,
});

describe("rollout groups", () => {
  const id = "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10";

  it("keep every installation in while the percentage grows", () => {
    let before: string[] = [];
    for (const percentage of [1, 5, 25, 50, 99, 100]) {
      const group = devices.filter((device) => isOffered(id, device, percentage));
      expect(before.every((device) => group.includes(device))).toBe(true);
      // Within four standard deviations of what the percentage says.
      const spread = 4 * Math.sqrt(devices.length * (percentage / 100) * (1 - percentage / 100));
      expect(Math.abs(group.length - (devices.length * percentage) / 100)).toBeLessThanOrEqual(spread);
      before = group;
    }
  });

  it("do not depend on how each platform writes the ID, and are drawn again for each update", () => {
    expect(devices.every((d) => isOffered(id, d.toUpperCase(), 25) === isOffered(id, d, 25))).toBe(true);
    const next = "92cf7f32-3ffc-4ae7-b3b6-25e55e2f7c30";
    expect(devices.some((d) => isOffered(id, d, 25) !== isOffered(next, d, 25))).toBe(true);
  });

  it("leave out whoever has no valid ID until the end", () => {
    for (const client of [undefined, "", "device-1", "x".repeat(5_000)]) {
      expect(isOffered(id, client, 99)).toBe(false);
      expect(isOffered(id, client, 100)).toBe(true);
    }
  });
});

describe("a gradual update", () => {
  it("only reaches its group, and everyone else keeps getting the stable one", async () => {
    const stable = await server.release(appId, signer, "stable");
    const next = await rollOut("next", 25);
    for (const device of devices.slice(0, 40)) {
      const expected = isOffered(next, device, 25) ? next : stable;
      expect(await as(device)).toBe(expected);
      expect(await as(device.toUpperCase())).toBe(expected);
    }
    expect(await server.idFor(appId)).toBe(stable);
  });

  it("keeps the signature of the publisher at every step", async () => {
    await server.release(appId, signer, "stable");
    const next = await rollOut("next", 5);
    const read = async () => {
      const response = await server.ask(appId, { "eas-client-id": inside(next, 5) });
      const part = readPart(response, await response.text());
      expect(verifies(part.body, part.headers.get("expo-signature"), signer.pem)).toBe(true);
      return part.body;
    };
    const first = await read();
    await change(next, { revision: 1, percentage: 50 });
    expect(await read()).toBe(first);
  });

  it("answers 204 outside the group when there is no stable update", async () => {
    const first = await rollOut("first", 25);
    expect(await as(inside(first, 25))).toBe(first);
    expect(await as(outside(first, 25))).toBe(204);
  });

  it("is limited to its channel, platform and runtime version", async () => {
    const stable = {
      android: await server.release(appId, signer, "a", audience("production", "android")),
      beta: await server.release(appId, signer, "b", audience("beta", "ios")),
      runtime: await server.release(appId, signer, "c", audience("production", "ios", "2.0.0")),
    };
    const next = await rollOut("next", 99);
    const device = inside(next, 99);
    expect(await as(device)).toBe(next);
    expect(await as(device, { "expo-platform": "android" })).toBe(stable.android);
    expect(await as(device, { "expo-channel-name": "beta" })).toBe(stable.beta);
    expect(await as(device, { "expo-runtime-version": "2.0.0" })).toBe(stable.runtime);
  });

  it("is limited to the builds that trust its key", async () => {
    const old = await server.release(appId, signer, "old");
    const certificate = { keyId: "second", pem: other.pem };
    await server.call(`/api/apps/${appId}/ota`, { method: "PUT", body: { enabled: true, certificate } });
    const first = await rollOut("main", 50);
    // Another key is another audience, so it has a rollout of its own.
    const second = await rollOut("second", 50, {}, other, "second");
    const withKey = (keyId: string) => ({ "expo-expect-signature": `sig, keyid="${keyId}"` });
    expect(await as(inside(first, 50), withKey("main"))).toBe(first);
    expect(await as(outside(first, 50), withKey("main"))).toBe(old);
    expect(await as(inside(second, 50), withKey("second"))).toBe(second);
    expect(await as(outside(second, 50), withKey("second"))).toBe(204);
    // Publishing for everyone with one key leaves the rollout of the other alone.
    await server.release(appId, other, "third", {}, "second");
    expect((await get(`updates/${first}`)).rollout.status).toBe("active");
    expect((await get(`updates/${second}`)).rollout.status).toBe("superseded");
  });

  it("stores nothing about the installations that ask", async () => {
    const next = await rollOut("next", 50);
    const device = inside(next, 50);
    await as(device);
    for (const { name } of server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      const rows = JSON.stringify(server.db.prepare(`SELECT * FROM "${name}"`).all(), (_, value: unknown) =>
        typeof value === "bigint" ? String(value) : value,
      );
      expect(rows.toLowerCase()).not.toContain(device);
    }
  });
});

describe("changing a rollout", () => {
  it("grows step by step to everyone", async () => {
    const stable = await server.release(appId, signer, "stable");
    const next = await rollOut("next", 5);
    const late = devices.find((d) => !isOffered(next, d, 50))!;
    for (const [i, percentage] of [25, 50].entries()) {
      const { status, body } = await change(next, { revision: i + 1, percentage });
      expect(status).toBe(200);
      expect(body).toMatchObject({ id: next, current: false, rollout: { status: "active", percentage, revision: i + 2 } });
      expect(await as(late)).toBe(stable);
    }
    expect((await get("active")).updates.map((u: any) => u.id)).toEqual([stable]);
    const done = await change(next, { revision: 3, percentage: 100 });
    expect(done.body).toMatchObject({ current: true, rollout: { status: "completed", percentage: 100 } });
    expect(await as(late)).toBe(next);
    expect(await server.idFor(appId)).toBe(next);
    const { updates, rollouts } = await get("active");
    expect([updates.map((u: any) => u.id), rollouts]).toEqual([[next], []]);
  });

  it("pauses new deliveries and resumes with the same group", async () => {
    const stable = await server.release(appId, signer, "stable");
    const next = await rollOut("next", 50);
    const [chosen, rest] = [inside(next, 50), outside(next, 50)];
    await change(next, { revision: 1, status: "paused" });
    // An app that already runs the newer one ignores the stable one, which is older.
    expect([await as(chosen), await as(rest)]).toEqual([stable, stable]);
    expect((await change(next, { revision: 2, percentage: 75 })).body.error).toContain("Resume it");
    expect((await change(next, { revision: 2, percentage: 50 })).status).toBe(409);
    await change(next, { revision: 2, status: "active" });
    expect([await as(chosen), await as(rest)]).toEqual([next, stable]);
    expect((await change(next, { revision: 3, status: "paused" })).status).toBe(200);
    const both = await change(next, { revision: 4, status: "active", percentage: 100 });
    expect(both.body.rollout.status).toBe("completed");
  });

  it("never shrinks, and never reopens once it ended", async () => {
    const stable = await server.release(appId, signer, "stable");
    const next = await rollOut("next", 50);
    expect((await change(next, { revision: 1, percentage: 25 })).body.error).toContain("can only grow");
    await change(next, { revision: 1, status: "cancelled" });
    for (const body of [{ percentage: 50 }, { percentage: 100 }, { status: "active" }, { status: "paused" }]) {
      const { status, body: answer } = await change(next, { revision: 2, ...body });
      expect([status, answer.error]).toEqual([409, "The rollout is already cancelled, which is final"]);
    }
    expect(await as(inside(next, 50))).toBe(stable);
    // It stays in sight, because part of the installations may still run it.
    expect((await get("active")).rollouts).toMatchObject([{ id: next, rollout: { status: "cancelled", percentage: 50 } }]);
    const later = await rollOut("later", 5);
    expect((await get("active")).rollouts.map((u: any) => u.id)).toEqual([later]);
  });

  it("lets only one of several simultaneous changes win", async () => {
    const next = await rollOut("next", 5);
    const answers = await Promise.all([
      change(next, { revision: 1, percentage: 25 }),
      change(next, { revision: 1, percentage: 100 }),
      change(next, { revision: 1, status: "paused" }),
      change(next, { revision: 1, status: "cancelled" }),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await get(`updates/${next}`)).rollout.revision).toBe(2);
  });

  it("accepts the same request again without recording it twice", async () => {
    const next = await rollOut("next", 5);
    for (let i = 0; i < 2; i++) expect((await change(next, { revision: 1, percentage: 25 })).body.rollout.revision).toBe(2);
    const { entries } = (await server.call(`/api/audit?action=ota.rollout&appId=${appId}`)).body;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      target: next,
      details: { channel: "production", platform: "ios", percentage: 25, previousPercentage: 5, status: "active" },
    });
  });

  it("refuses what is malformed, unknown or not gradual", async () => {
    const all = await server.release(appId, signer, "all");
    expect((await change(all, { revision: 1, percentage: 50 })).status).toBe(409);
    const next = await rollOut("next", 5);
    const wrong = [
      {},
      { revision: 1 },
      { percentage: 25 },
      { revision: 1, percentage: 0 },
      { revision: 1, percentage: 101 },
      { revision: 1, percentage: 12.5 },
      { revision: 1, status: "completed" },
      { revision: 1, status: "paused", percentage: 25 },
      { revision: 1, percentage: 25, force: true },
    ];
    for (const body of wrong) expect([body, (await change(next, body)).status]).toEqual([body, 400]);
    expect((await change("6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10", { revision: 1, percentage: 25 })).status).toBe(404);
  });

  it("needs access to publish in this app", async () => {
    const tokenFor = async (scopes: string[], appIds: string[]) =>
      (await server.call("/api/access/tokens", { method: "POST", body: { name: "t", scopes, appIds } })).body.secret as string;
    const next = await rollOut("next", 5);
    const elsewhere = await server.createOtaApp(signer, "Elsewhere");
    const body = { revision: 1, percentage: 25 };
    expect((await change(next, body, await tokenFor(["read", "write"], [appId]))).status).toBe(403);
    expect((await change(next, body, await tokenFor(["ota"], [elsewhere]))).status).toBe(404);
    expect((await change(next, body, await tokenFor(["ota"], [appId]))).status).toBe(200);
  });
});

describe("publishing during a rollout", () => {
  it("refuses a second gradual update and stores nothing of it", async () => {
    await server.release(appId, signer, "stable");
    const next = await rollOut("next", 5);
    await change(next, { revision: 1, status: "paused" });
    await expect(rollOut("later", 5)).rejects.toThrow(`already has an open rollout, ${next}`);
    expect((await get("updates")).updates).toHaveLength(2);
    // Other platforms of the same request are not published either.
    server.clock.now += 1_000;
    await server.upload(appId, "both");
    await server.upload(appId, "png both");
    const both = [audience("production", "android"), audience("production", "ios")].map((over) =>
      signed(JSON.stringify(server.manifestOf(appId, "both", over)), signer),
    );
    expect((await server.publish(appId, both, ADMIN, 5)).status).toBe(409);
    expect((await get("updates")).updates).toHaveLength(2);
  });

  it("an update for everyone replaces it", async () => {
    await server.release(appId, signer, "stable");
    const next = await rollOut("next", 50);
    const fix = await server.release(appId, signer, "fix");
    expect([await as(inside(next, 50)), await as(outside(next, 50))]).toEqual([fix, fix]);
    expect((await get(`updates/${next}`)).rollout).toMatchObject({ status: "superseded", percentage: 50, revision: 2 });
    const { entries } = (await server.call(`/api/audit?action=ota.publish&appId=${appId}`)).body;
    expect(entries.map((e: any) => e.details.endedRollouts)).toEqual([[next], undefined, undefined]);
    expect((await change(next, { revision: 2, percentage: 100 })).status).toBe(409);
    expect((await get("active")).rollouts).toEqual([]);
  });

  it("a rollback to the stable update reaches everyone, and cannot be gradual", async () => {
    const stable = await server.release(appId, signer, "stable");
    const next = await rollOut("next", 50);
    server.clock.now += 1_000;
    const manifest = server.manifestOf(appId, "stable");
    const update = { ...signed(JSON.stringify(manifest), signer), rollbackOf: stable };
    expect((await server.publish(appId, [update], ADMIN, 5)).status).toBe(400);
    expect((await server.publish(appId, [update])).status).toBe(201);
    expect([await as(inside(next, 50)), await as(outside(next, 50))]).toEqual([manifest.id, manifest.id]);
  });

  it("only accepts whole percentages between 1 and 99", async () => {
    await server.upload(appId, "x");
    await server.upload(appId, "png x");
    const update = signed(JSON.stringify(server.manifestOf(appId, "x")), signer);
    for (const percentage of [0, 100, 5.5]) expect((await server.publish(appId, [update], ADMIN, percentage)).status).toBe(400);
    expect((await get("updates")).updates).toEqual([]);
    expect((await get("")).manifestUrl).toStartWith(PUBLIC_URL);
  });
});

it("is deleted with its app", async () => {
  await rollOut("next", 5);
  await server.call(`/api/apps/${appId}`, { method: "DELETE" });
  expect(server.db.prepare("SELECT COUNT(*) AS n FROM ota_rollouts WHERE app_id = ?").get(appId)).toEqual({ n: 0 });
});
