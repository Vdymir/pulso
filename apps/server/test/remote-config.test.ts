import { beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the migration test opens a real temporary database file.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper for the temporary database.
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";

const ADMIN = "adm_test";
let db: DB;
let app: ReturnType<typeof createApp>;
let clock = 1_000_000;

const api = async (path: string, init: { method?: string; body?: unknown; raw?: string; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

const sdkConfig = (key: string | undefined, headers: Record<string, string> = {}) =>
  app.request("/v1/config", {
    headers: { ...(key !== undefined ? { "x-pulso-config-key": key } : {}), ...headers },
  });

const createAppRecord = async (name = "Config App") => {
  const res = await api("/api/apps", { method: "POST", body: { name } });
  expect(res.status).toBe(201);
  return res.body as { id: string; publicKey: string };
};

const base = (appId: string, env = "dev") => `/api/apps/${appId}/config/envs/${env}`;
const keysPath = (appId: string) => `/api/apps/${appId}/config/keys`;
const createKey = async (appId: string, body: Record<string, unknown>) => {
  const res = await api(keysPath(appId), { method: "POST", body });
  expect(res.status).toBe(201);
  return res.body as { key: string; revision: number; type: string };
};
const publish = (appId: string, env: string, body: Record<string, unknown>) =>
  api(`${base(appId, env)}/versions`, { method: "POST", body });
const auditEntries = async () =>
  (await api("/api/audit?action=config&limit=200")).body.entries as {
    action: string;
    target: string;
    appId: string;
    details: any;
  }[];

beforeEach(() => {
  clock += 100_000;
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => clock });
});

describe("schema and migration", () => {
  it("adds Remote Config tables to a database created before the module and keeps flags working", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "pulso-config-migration-"));
    const path = join(dir, "pulso.db");
    try {
      const old = openDb(path);
      const created = createApp(old, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
      const appRes = await created.request("/api/apps", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "Existing" }),
      });
      const { id, publicKey } = (await appRes.json()) as { id: string; publicKey: string };
      await created.request(`/api/apps/${id}/flags/old-flag`, {
        method: "PUT",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ type: "string", defaultValue: "kept" }),
      });
      old.exec("DROP TABLE config_public_keys; DROP TABLE config_versions; DROP TABLE config_envs; DROP TABLE config_keys;");
      old.close();

      const migrated = openDb(path);
      const restarted = createApp(migrated, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
      const keys = await restarted.request(`/api/apps/${id}/config/keys`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ key: "migrated", type: "boolean", defaultValue: true }),
      });
      expect(keys.status).toBe(201);
      const flag = await restarted.request(`/v1/flags?key=${publicKey}`, {
        method: "POST",
        body: JSON.stringify({ context: {} }),
      });
      expect(flag.status).toBe(200);
      expect(await flag.json()).toMatchObject({ flags: { "old-flag": "kept" } });
      const auth = await restarted.request(`/v1/config`, {
        headers: { authorization: `Bearer ${ADMIN}` },
      });
      expect(auth.status).toBe(401);
      expect(publicKey).toStartWith("pk_");
      migrated.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("keys and publishing", () => {
  it("creates typed keys, keeps types immutable and rejects duplicate or invalid definitions", async () => {
    const a = await createAppRecord();
    const names = ["bool", "text", "count", "payload"];
    const types = ["boolean", "string", "number", "json"] as const;
    const defaults: unknown[] = [true, "hello", 42.5, { nested: [1, null, "x"] }];
    for (let i = 0; i < names.length; i++) {
      const res = await api(keysPath(a.id), {
        method: "POST",
        body: { key: names[i], type: types[i], defaultValue: defaults[i], description: "desc" },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ key: names[i], type: types[i], defaultValue: defaults[i], archived: false, revision: 1 });
    }
    expect(
      (await api(keysPath(a.id), { method: "POST", body: { key: "bool", type: "boolean", defaultValue: false } })).status,
    ).toBe(409);
    expect(
      (await api(keysPath(a.id), { method: "POST", body: { key: "bad key", type: "string", defaultValue: "x" } })).status,
    ).toBe(400);
    expect((await api(keysPath(a.id), { method: "POST", body: { key: "n", type: "number", defaultValue: "1" } })).status).toBe(
      400,
    );
    expect(
      (await api(keysPath(a.id), { method: "POST", body: { key: "j", type: "json", defaultValue: undefined } })).status,
    ).toBe(400);
    // The SDKs only read objects and arrays from a json key, so anything else would never reach an app.
    for (const defaultValue of ["text", 5, true, null]) {
      const scalar = await api(keysPath(a.id), { method: "POST", body: { key: "scalar", type: "json", defaultValue } });
      expect(scalar.status).toBe(400);
      expect(scalar.body.error).toContain("an object or an array");
      const patched = await api(`${keysPath(a.id)}/payload`, { method: "PATCH", body: { defaultValue } });
      expect(patched.status).toBe(400);
      const published = await api(`${base(a.id)}/versions`, {
        method: "POST",
        body: { values: { payload: { value: defaultValue } } },
      });
      expect(published.status).toBe(400);
      expect(published.body.error).toContain("an object or an array");
    }
    const inf = await api(keysPath(a.id), {
      method: "POST",
      raw: '{"key":"inf","type":"number","defaultValue":1e400}',
    });
    expect(inf.status).toBe(400);
    const jsonInf = await api(keysPath(a.id), {
      method: "POST",
      raw: '{"key":"jinf","type":"json","defaultValue":{"n":1e400}}',
    });
    expect(jsonInf.status).toBe(400);

    const listed = (await api(keysPath(a.id))).body.keys as any[];
    expect(listed.map((k) => k.key)).toEqual(["bool", "count", "payload", "text"]);
    expect(listed.find((k) => k.key === "payload").defaultValue).toEqual({ nested: [1, null, "x"] });

    expect((await api(`${keysPath(a.id)}/count`, { method: "PATCH", body: { type: "string" } })).status).toBe(400);
    expect((await api(`${keysPath(a.id)}/count`, { method: "PATCH", body: { defaultValue: "nope" } })).status).toBe(400);
    const patched = await api(`${keysPath(a.id)}/count`, {
      method: "PATCH",
      body: { defaultValue: 7, description: null, expectedRevision: 1 },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ key: "count", type: "number", defaultValue: 7, archived: false, revision: 2 });
    expect(patched.body.description).toBeUndefined();
    const noop = await api(`${keysPath(a.id)}/count`, {
      method: "PATCH",
      body: { defaultValue: 7, description: "   ", expectedRevision: 2 },
    });
    expect(noop.status).toBe(200);
    expect(noop.body.revision).toBe(2);
    const stale = await api(`${keysPath(a.id)}/count`, {
      method: "PATCH",
      body: { defaultValue: 8, expectedRevision: 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: "Config key changed since you opened it", currentRevision: 2 });
  });

  it("publishes snapshots atomically, validates types, limits and archives keys", async () => {
    const a = await createAppRecord("Limits");
    await createKey(a.id, { key: "a", type: "number", defaultValue: 1 });
    await createKey(a.id, { key: "b", type: "boolean", defaultValue: true });
    await createKey(a.id, { key: "s", type: "string", defaultValue: "default" });
    await createKey(a.id, { key: "j", type: "json", defaultValue: { ok: true } });

    expect((await api(`${base(a.id)}/active`)).body).toEqual({ version: 0, values: {}, message: null, createdAt: null });
    expect((await api(`${base(a.id)}/versions/0`)).body).toEqual({ version: 0, values: {}, message: null, createdAt: null });
    expect((await api(`${base(a.id)}/versions`)).body).toEqual({ versions: [] });

    const badValue = await publish(a.id, "dev", { values: { a: { value: "one" } } });
    expect(badValue.status).toBe(400);
    expect(badValue.body.error).toContain("a");
    expect((await publish(a.id, "dev", { values: { missing: { value: 1 } } })).status).toBe(400);
    const infValue = await api(`${base(a.id)}/versions`, {
      method: "POST",
      raw: '{"values":{"j":{"value":{"x":1e400}}}}',
    });
    expect(infValue.status).toBe(400);

    const one = await publish(a.id, "dev", {
      values: { a: { value: 10 }, b: { enabled: false }, j: { value: [1, null, { deep: true }] } },
      message: " first ",
    });
    expect(one.status).toBe(201);
    expect(one.body).toMatchObject({
      version: 1,
      message: "first",
      values: {
        a: { type: "number", value: 10, enabled: true },
        b: { type: "boolean", value: true, enabled: false },
        j: { type: "json", value: [1, null, { deep: true }], enabled: true },
        s: { type: "string", value: "default", enabled: true },
      },
    });

    const archived = await api(`${keysPath(a.id)}/b`, { method: "PATCH", body: { archived: true } });
    expect(archived.status).toBe(200);
    expect(archived.body.archived).toBe(true);
    expect((await publish(a.id, "dev", { values: { b: { value: false } } })).status).toBe(400);
    const two = await publish(a.id, "dev", { values: { s: { value: "v2" } } });
    expect(two.status).toBe(201);
    expect(Object.keys(two.body.values)).toEqual(["a", "j", "s"]);
    expect((await api(`${base(a.id)}/versions/1`)).body.values.b).toMatchObject({ enabled: false });
    expect((await api(`${base(a.id)}/versions/2`)).body.values.b).toBeUndefined();

    const beforeRows = db.prepare("SELECT COUNT(*) n FROM config_versions").get() as { n: number };
    const beforeAudit = (await auditEntries()).length;
    const tooLarge = await publish(a.id, "dev", { values: { s: { value: "x".repeat(70_000) } } });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({ error: "Published configuration exceeds 64 KiB" });
    expect((db.prepare("SELECT COUNT(*) n FROM config_versions").get() as { n: number }).n).toBe(beforeRows.n);
    expect((await auditEntries()).length).toBe(beforeAudit);
    expect((await api(`${base(a.id)}/active`)).body.version).toBe(2);

    // A direct database mutation of an immutable snapshot is rejected.
    expect(() => db.prepare("UPDATE config_versions SET message = 'changed' WHERE version = 1").run()).toThrow(
      "config versions are immutable",
    );
  });
});

describe("SDK contract and environment keys", () => {
  it("isolates apps and environments, enforces hashed keys, revocation and ignores query environment", async () => {
    const a = await createAppRecord("App A");
    const b = await createAppRecord("App B");
    await createKey(a.id, { key: "mode", type: "string", defaultValue: "default" });
    await createKey(b.id, { key: "mode", type: "string", defaultValue: "default" });
    await publish(a.id, "dev", { values: { mode: { value: "a-dev" } } });
    await publish(a.id, "prod", { values: { mode: { value: "a-prod" } } });
    await publish(b.id, "dev", { values: { mode: { value: "b-dev" } } });

    const createdDev = await api(`${base(a.id, "dev")}/keys`, { method: "POST", body: { name: "Dev client" } });
    expect(createdDev.status).toBe(201);
    const devKey = createdDev.body.key as string;
    expect(devKey).toStartWith("pck_");
    const createdProd = await api(`${base(a.id, "production")}/keys`, { method: "POST", body: {} });
    const prodKey = createdProd.body.key as string;
    const createdB = await api(`${base(b.id, "preview")}/keys`, { method: "POST", body: {} });
    const bKey = createdB.body.key as string;

    const devList = await api(`${base(a.id, "development")}/keys`);
    expect(devList.status).toBe(200);
    expect(devList.body.keys).toHaveLength(1);
    expect(JSON.stringify(devList.body)).not.toContain(devKey);
    const stored = db.prepare("SELECT * FROM config_public_keys WHERE id = ?").get(createdDev.body.id) as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain(devKey);
    expect(stored.key_hash).toMatch(/^[a-f0-9]{64}$/);

    const dev = await sdkConfig(devKey);
    expect(dev.status).toBe(200);
    expect(await dev.json()).toEqual({ version: 1, values: { mode: { type: "string", value: "a-dev" } } });
    expect(dev.headers.get("access-control-allow-origin")).toBe("*");
    expect(dev.headers.get("access-control-expose-headers")).toBe("ETag");
    const prod = await sdkConfig(prodKey);
    expect(await prod.json()).toEqual({ version: 1, values: { mode: { type: "string", value: "a-prod" } } });
    const other = await sdkConfig(bKey);
    expect(await other.json()).toEqual({ version: 0, values: {} });

    // Query parameters never select an environment; only the scoped key authorizes a response.
    const forced = await app.request("/v1/config?env=production&key=" + prodKey, {
      headers: { "x-pulso-config-key": devKey },
    });
    expect(await forced.json()).toEqual({ version: 1, values: { mode: { type: "string", value: "a-dev" } } });
    expect((await sdkConfig(undefined)).status).toBe(401);
    expect((await sdkConfig(a.publicKey)).status).toBe(401);
    expect((await sdkConfig(ADMIN)).status).toBe(401);
    expect((await sdkConfig(devKey, { authorization: `Bearer ${ADMIN}` })).status).toBe(200);

    // Every invalid key shape gets the same bare 401: no values, ETag or environment hints.
    for (const bad of [undefined, "", "pck_unknown", "pck_", a.publicKey, ADMIN, prodKey.slice(0, -1)]) {
      const rejected = await sdkConfig(bad);
      expect(rejected.status).toBe(401);
      expect(await rejected.json()).toEqual({ error: "invalid config key" });
      expect(rejected.headers.get("etag")).toBeNull();
    }
    const rejectedNoHeader = await app.request("/v1/config?env=production&key=" + prodKey);
    expect(rejectedNoHeader.status).toBe(401);
    expect(await rejectedNoHeader.json()).toEqual({ error: "invalid config key" });

    // A key from another app cannot be revoked through this app's path.
    expect((await api(`${base(a.id, "preview")}/keys/${createdB.body.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await sdkConfig(bKey)).status).toBe(200);
    expect((await api(`${base(a.id, "dev")}/keys/${createdDev.body.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await sdkConfig(devKey)).status).toBe(401);
    expect((await api(`${base(a.id, "dev")}/keys/${createdDev.body.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await api(`${base(a.id, "dev")}/keys`)).body.keys).toEqual([]);
    expect((await sdkConfig(prodKey)).status).toBe(200);
    expect((await api(`${base(a.id, "staging")}/active`)).status).toBe(400);

    const audit = await auditEntries();
    expect(audit.some((e) => e.action === "config.public_key.revoke" && e.target === createdDev.body.id)).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(devKey);
  });

  it("supports ETag, If-None-Match, 304, CORS GET and only returns enabled values", async () => {
    const a = await createAppRecord("Etags");
    await createKey(a.id, { key: "enabled", type: "string", defaultValue: "yes" });
    await createKey(a.id, { key: "hidden", type: "boolean", defaultValue: false });
    const created = await api(`${base(a.id)}/keys`, { method: "POST", body: {} });
    const key = created.body.key as string;
    const empty = await sdkConfig(key);
    expect(await empty.json()).toEqual({ version: 0, values: {} });

    await publish(a.id, "dev", {
      values: { enabled: { value: "one" }, hidden: { enabled: false } },
    });
    const first = await sdkConfig(key);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag") as string;
    expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(await first.json()).toEqual({ version: 1, values: { enabled: { type: "string", value: "one" } } });

    const cached = await sdkConfig(key, { "if-none-match": etag });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    expect(cached.headers.get("etag")).toBe(etag);
    expect(cached.headers.get("access-control-allow-origin")).toBe("*");
    expect(cached.headers.get("access-control-expose-headers")).toBe("ETag");
    expect(cached.headers.get("cache-control")).toBe("no-cache");
    expect(cached.headers.get("vary")).toContain("x-pulso-config-key");
    expect(cached.headers.get("vary")).toContain("if-none-match");
    expect((await sdkConfig(key, { "if-none-match": `"other", W/${etag}` })).status).toBe(304);
    expect((await sdkConfig(key, { "if-none-match": '"other"' })).status).toBe(200);

    // An ETag from one environment is not a match for another environment's snapshot.
    const prodCreated = await api(`${base(a.id, "production")}/keys`, { method: "POST", body: {} });
    const prodKey = prodCreated.body.key as string;
    await publish(a.id, "production", { values: { enabled: { value: "prod" }, hidden: { enabled: false } } });
    const prod = await sdkConfig(prodKey, { "if-none-match": etag });
    expect(prod.status).toBe(200);
    expect(prod.headers.get("etag")).not.toBe(etag);
    expect(await prod.json()).toEqual({ version: 1, values: { enabled: { type: "string", value: "prod" } } });

    await publish(a.id, "dev", { values: { enabled: { value: "two" }, hidden: { enabled: false } } });
    const second = await sdkConfig(key, { "if-none-match": etag });
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).not.toBe(etag);
    expect(await second.json()).toEqual({ version: 2, values: { enabled: { type: "string", value: "two" } } });

    const options = await app.request("/v1/config", {
      method: "OPTIONS",
      headers: {
        origin: "https://app.example",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-pulso-config-key, if-none-match",
      },
    });
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-origin")).toBe("*");
    expect(options.headers.get("access-control-allow-methods")).toContain("GET");
    expect(options.headers.get("access-control-allow-headers")).toContain("x-pulso-config-key");
    expect(options.headers.get("access-control-allow-headers")).toContain("if-none-match");
    expect(options.headers.get("access-control-max-age")).toBe("86400");
  });
});
