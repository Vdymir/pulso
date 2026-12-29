// The credentials of backends: who may make them, that a secret is shown once, replacing it and what the operator sets.
import { afterEach, describe, expect, it } from "bun:test";
import { parseBackendConfig, ratesOf } from "../src/backend-limits.ts";
import { BACKEND_LIMITS, backendCredentialsSchema } from "../src/backend-trace-schemas.ts";
import { HOUR, openWorld, request, span, type World } from "./helpers/otlp.ts";

const open: World[] = [];
afterEach(() => {
  for (const { db } of open.splice(0)) db.close();
});
const ready = async () => {
  const w = openWorld();
  open.push(w);
  const { id } = await w.newApp();
  const base = `/api/apps/${id}/backend-credentials`;
  const list = async () => backendCredentialsSchema.parse((await w.api(base)).body).credentials;
  const works = async (secret: string) => (await w.send(secret, request([span()]))).status === 200;
  return Object.assign(w, { id, base, list, works });
};

describe("backend credentials", () => {
  it("show their secret once and store only its hash", async () => {
    const w = await ready();
    const made = await w.api(w.base, { body: { name: "Checkout", environment: "production", service: "shop" } });
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toContain("no-store");
    const { secret, credential } = made.body as { secret: string; credential: { prefix: string } };
    expect(secret).toMatch(/^otlp_[\w-]{43}$/);
    expect(secret.startsWith(credential.prefix)).toBe(true);
    expect(await w.list()).toMatchObject([
      { name: "Checkout", environment: "production", service: "shop", signals: ["traces"], lastUsedAt: null, previous: null },
    ]);
    const stored = JSON.stringify([
      w.db.prepare("SELECT * FROM backend_credentials").all(),
      w.db.prepare("SELECT * FROM audit_log").all(),
    ]);
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(secret.slice(20));
    expect(await w.works(secret)).toBe(true);
    expect((await w.list())[0]!.lastUsedAt).toBe(w.now);
  });

  it("are checked before they are made, and an app has a few", async () => {
    const w = await ready();
    for (const body of [
      {},
      { name: "x" },
      { name: "x", environment: "" },
      { name: "x", environment: "production", service: "" },
      { name: "x", environment: "production", signals: ["metrics"] },
    ])
      expect((await w.api(w.base, { body })).status).toBe(400);
    for (let i = 0; i < BACKEND_LIMITS.credentialsPerApp; i++) await w.newCredential(w.id);
    expect((await w.api(w.base, { body: { name: "x", environment: "production" } })).status).toBe(409);
    expect((await w.api("/api/apps/missing/backend-credentials")).status).toBe(404);
    expect((await w.api("/api/apps/missing/backend-credentials", { body: { name: "x", environment: "y" } })).status).toBe(404);
  });

  it("are replaced while the one before still works for some hours", async () => {
    const w = await ready();
    const { secret: first, credential } = await w.newCredential(w.id);
    const rotate = async (body: unknown = {}) => (await w.api(`${w.base}/${credential.id}/rotation`, { body })).body;
    const { secret: second } = await rotate();
    expect(second).not.toBe(first);
    expect([await w.works(first), await w.works(second)]).toEqual([true, true]);
    // Whoever replaces it sees whether something still uses the old one.
    expect((await w.list())[0]!.previous).toEqual({ until: w.now + 24 * HOUR, lastUsedAt: w.now });
    w.now += 24 * HOUR;
    expect([await w.works(first), await w.works(second)]).toEqual([false, true]);
    expect((await w.list())[0]!.previous).toBeNull();

    const { secret: third } = await rotate({ overlapHours: 168 });
    const { secret: fourth } = await rotate({ overlapHours: 0 });
    expect(await Promise.all([first, second, third, fourth].map(w.works))).toEqual([false, false, false, true]);
    expect((await w.api(`${w.base}/${credential.id}/rotation`, { body: { overlapHours: 169 } })).status).toBe(400);
    expect((await w.api(`${w.base}/missing/rotation`, { body: {} })).status).toBe(404);
  });

  it("stop at once when they are revoked, and what they sent stays", async () => {
    const w = await ready();
    const { secret, credential } = await w.newCredential(w.id);
    await w.works(secret);
    const other = (await w.newApp("Other")).id;
    expect((await w.api(`/api/apps/${other}/backend-credentials/${credential.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await w.api(`/api/apps/${other}/backend-credentials/${credential.id}/rotation`, { body: {} })).status).toBe(404);
    expect((await w.api(`${w.base}/${credential.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await w.works(secret)).toBe(false);
    expect((await w.api(`${w.base}/${credential.id}`, { method: "DELETE" })).status).toBe(404);
    expect(w.rows()).toHaveLength(1);
  });

  it("show that they are used also when nothing of it is stored", async () => {
    const w = await ready();
    const { secret } = await w.newCredential(w.id, { service: "another" });
    expect((await w.send(secret, request([span()]))).rejected).toBe(1);
    expect((await w.list())[0]!.lastUsedAt).toBe(w.now);
  });

  it("stop also in the middle of a request", async () => {
    const w = await ready();
    const { secret, credential } = await w.newCredential(w.id);
    const large = w.send(secret, request(Array.from({ length: 2_000 }, () => span())));
    while (w.rows().length === 0) await new Promise((resolve) => setImmediate(resolve));
    await w.api(`${w.base}/${credential.id}`, { method: "DELETE" });
    expect(await large).toMatchObject({ status: 401, message: "The credential was revoked" });
    expect(w.rows().length).toBeLessThan(2_000);
  });

  it("belong to who may manage the app, and the audit log has what they did", async () => {
    const w = await ready();
    const token = async (scope: string) =>
      (await w.api("/api/access/tokens", { body: { name: scope, scopes: [scope], appIds: [w.id] } })).body.secret as string;
    const [reader, manager] = [await token("read"), await token("manage")];
    expect([typeof reader, typeof manager]).toEqual(["string", "string"]);
    const body = { name: "x", environment: "production" };
    expect((await w.api(w.base, { bearer: reader })).status).toBe(403);
    expect((await w.api(w.base, { bearer: reader, body })).status).toBe(403);
    expect((await w.api(`/api/apps/${w.id}/backend-telemetry`, { bearer: reader })).status).toBe(200);
    const made = await w.api(w.base, { bearer: manager, body });
    expect(made.status).toBe(201);
    const { id } = made.body.credential;
    await w.api(`${w.base}/${id}/rotation`, { bearer: manager, body: { overlapHours: 1 } });
    await w.api(`${w.base}/${id}`, { bearer: manager, method: "DELETE" });
    const { entries } = (await w.api("/api/audit")).body as { entries: { action: string; target: string; details: unknown }[] };
    const done = entries.filter((e) => e.action.startsWith("backend_credential.") && e.target === id);
    expect(done.map((e) => [e.action, e.details])).toEqual([
      ["backend_credential.revoke", body],
      ["backend_credential.rotate", { ...body, overlapHours: 1 }],
      ["backend_credential.create", body],
    ]);
  });
});

describe("settings of the operator", () => {
  it("have defaults, and stop the server when one is wrong", () => {
    expect(parseBackendConfig({})).toEqual({ enabled: true, spansPerMinute: 600_000, days: 7, megabytes: 2_048 });
    const all = {
      PULSO_TRACES: "OFF",
      PULSO_TRACE_SPANS_PER_MINUTE: "1000",
      PULSO_TRACE_DAYS: "90",
      PULSO_TRACE_MAX_MB: "500",
    };
    expect(parseBackendConfig(all)).toEqual({ enabled: false, spansPerMinute: 1_000, days: 90, megabytes: 500 });
    for (const [name, value] of [
      ["PULSO_TRACES", "yes"],
      ["PULSO_TRACE_SPANS_PER_MINUTE", "999"],
      ["PULSO_TRACE_DAYS", "0"],
      ["PULSO_TRACE_DAYS", "1.5"],
      ["PULSO_TRACE_MAX_MB", "2GB"],
    ] as const)
      expect(() => parseBackendConfig({ [name]: value })).toThrow(name);
    expect(ratesOf(parseBackendConfig({}))).toEqual({ server: 600_000, app: 300_000, credential: 150_000 });
  });
});
