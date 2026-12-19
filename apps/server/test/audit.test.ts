import { beforeEach, describe, expect, it } from "bun:test";
import { AUDIT_RETENTION_MS, pseudonym } from "../src/audit.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";

const ADMIN = "adm_test_0123456789abcdef0123456789abcdef";
const PASSWORD = "correct horse battery";
const DAY = 86_400_000;
let clock = 1_700_000_000_000;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;

const call = async (
  path: string,
  init: { method?: string; body?: unknown; bearer?: string; cookie?: string } = {},
): Promise<{ status: number; body: any; cookie: string | null }> => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-requested-with": "pulso" };
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.cookie) headers.cookie = init.cookie;
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  const setCookie = res.headers.get("set-cookie");
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    cookie: setCookie ? (setCookie.split(";")[0] as string) : null,
  };
};
const admin = (path: string, init: Parameters<typeof call>[1] = {}) => call(path, { bearer: ADMIN, ...init });
const log = async (query = "") => (await admin(`/api/audit${query}`)).body;

const join = async (email: string, role: string, appIds: string[] | null = null) => {
  const created = await admin("/api/access/members", { method: "POST", body: { email, name: email, role, appIds } });
  const accepted = await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: PASSWORD } });
  return { id: created.body.member.id as string, cookie: accepted.cookie as string, invite: created.body.invite as string };
};

const build = (overrides: Partial<Parameters<typeof createApp>[1]> = {}) =>
  createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.com",
    now: () => clock,
    adminTokenSource: "file",
    ...overrides,
  });

let appA: any, appB: any;
beforeEach(async () => {
  clock = 1_700_000_000_000;
  db = openDb(":memory:");
  app = build();
  appA = (await admin("/api/apps", { method: "POST", body: { name: "A" } })).body;
  appB = (await admin("/api/apps", { method: "POST", body: { name: "B" } })).body;
});

describe("audit log", () => {
  it("records who changed what, newest first, without reads", async () => {
    const { cookie } = await join("ed@example.com", "editor");
    await call(`/api/apps/${appA.id}/flags/new_checkout`, {
      method: "PUT",
      cookie,
      body: { type: "boolean", defaultValue: false, enabled: true, rules: [] },
    });
    await call(`/api/apps/${appA.id}/overview`, { cookie });
    const { entries } = await log();
    expect(entries.map((e: any) => e.action)).toEqual([
      "flag.update",
      "auth.invite_accepted",
      "member.invite",
      "app.create",
      "app.create",
    ]);
    expect(entries[0]).toMatchObject({
      at: clock,
      appId: appA.id,
      target: "new_checkout",
      actor: { kind: "member", name: "ed@example.com", via: "session" },
      details: { type: "boolean", enabled: true, rules: 0 },
    });
    expect(entries[2]).toMatchObject({
      actor: { kind: "owner", via: "bearer" },
      details: { email: "ed@example.com", role: "editor" },
    });
    expect(entries[3]).toMatchObject({ appId: appB.id, target: appB.id, details: { name: "B" } });
  });

  it("never stores passwords, tokens, invites or webhook secrets", async () => {
    const { invite } = await join("a@example.com", "viewer");
    const { secret } = (await admin("/api/access/tokens", { method: "POST", body: { name: "ci", scopes: ["read"] } })).body;
    await admin(`/api/apps/${appA.id}`, { method: "PATCH", body: { rcSigningSecret: "whsec_very_secret" } });
    await call("/api/auth/login", { method: "POST", body: { email: "a@example.com", password: "wrong password!" } });
    await call("/api/auth/login", { method: "POST", body: { token: "adm_guess" } });
    const dump = JSON.stringify(db.prepare("SELECT * FROM audit_log").all());
    for (const leak of [
      ADMIN,
      PASSWORD,
      "wrong password!",
      "adm_guess",
      invite,
      secret,
      "whsec_very_secret",
      appA.revenueCat.authorizationHeader,
    ])
      expect(dump).not.toContain(leak);
    expect((await log("?action=app.update")).entries[0].details).toEqual({ signingSecret: "set" });
  });

  it("pseudonymises end users in erasure and export entries", async () => {
    await admin(`/api/apps/${appA.id}/users/ana@example.com/export`);
    await admin(`/api/apps/${appA.id}/users/ana@example.com`, { method: "DELETE", body: { confirm: "ana@example.com" } });
    const { entries } = await log("?action=user");
    expect(entries.map((e: any) => [e.action, e.target])).toEqual([
      ["user.erase", pseudonym("ana@example.com")],
      ["user.export", pseudonym("ana@example.com")],
    ]);
    expect(JSON.stringify(entries)).not.toContain("ana@example.com");
  });

  it("records sign-ins, failures, sign-outs and denied requests", async () => {
    const { cookie } = await join("v@example.com", "viewer", [appA.id]);
    await call("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: "nope nope nope" } });
    await call(`/api/apps/${appA.id}/flags/x`, { method: "DELETE", cookie });
    await call(`/api/apps/${appB.id}/overview`, { cookie });
    await call("/api/auth/logout", { method: "POST", cookie });
    const { entries } = await log();
    expect(entries.slice(0, 4).map((e: any) => [e.action, e.details])).toEqual([
      ["auth.logout", null],
      ["access.denied", { method: "GET", route: "/api/apps/:appId/overview", reason: "app" }],
      ["access.denied", { method: "DELETE", route: "/api/apps/:appId/flags/:key", reason: "permission", needs: "write" }],
      ["auth.login_failed", { method: "password" }],
    ]);
    expect(entries[3]).toMatchObject({ actor: null, target: "v@example.com" });
  });

  it("is only for admins, filters by action and app, and pages", async () => {
    const { cookie } = await join("e@example.com", "editor");
    expect((await call("/api/audit", { cookie })).status).toBe(403);
    for (let i = 0; i < 5; i++) await admin(`/api/apps/${appA.id}/flags/f${i}`, { method: "DELETE" });
    const first = await log(`?action=flag&appId=${appA.id}&limit=3`);
    expect(first.entries.map((e: any) => e.target)).toEqual(["f4", "f3", "f2"]);
    const second = await log(`?action=flag&appId=${appA.id}&limit=3&before=${first.next}`);
    expect(second.entries.map((e: any) => e.target)).toEqual(["f1", "f0"]);
    expect(second.next).toBeNull();
    expect((await log(`?appId=${appB.id}`)).entries.map((e: any) => e.action)).toEqual(["app.create"]);
  });

  it("takes the client address from X-Forwarded-For only behind a trusted proxy", async () => {
    const flag = (name: string) =>
      app.request(`/api/apps/${appA.id}/flags/${name}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ADMIN}`, "x-forwarded-for": "203.0.113.9, 198.51.100.7" },
      });
    await flag("direct");
    app = build({ trustProxy: true });
    await flag("proxied");
    const { entries } = await log("?action=flag");
    expect(entries.map((e: any) => [e.target, e.client ?? null])).toEqual([
      ["proxied", "198.51.100.7"],
      ["direct", null],
    ]);
  });

  it("names revoked tokens", async () => {
    const { token } = (await admin("/api/access/tokens", { method: "POST", body: { name: "CI", scopes: ["sourcemaps"] } })).body;
    await admin(`/api/access/tokens/${token.id}`, { method: "DELETE" });
    expect((await log("?action=token.revoke")).entries[0]).toMatchObject({ target: token.id, details: { name: "CI" } });
  });

  it("forgets entries after a year", async () => {
    clock += AUDIT_RETENTION_MS + DAY;
    await admin(`/api/apps/${appA.id}/flags/late`, { method: "DELETE" });
    expect(app.audit.prune()).toBe(2);
    expect((await log()).entries.map((e: any) => e.target)).toEqual(["late"]);
  });
});

describe("security center", () => {
  const checks = async () => {
    const res = await admin("/api/security");
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.checks.map((c: any) => [c.id, c]));
  };

  it("flags a temporary token, plain HTTP and missing team accounts", async () => {
    app = build({ adminTokenSource: "temporary", publicUrl: "http://pulso.example.com" });
    const c = await checks();
    expect(c.admin_token.level).toBe("risk");
    expect(c.https.level).toBe("risk");
    expect(c.team_accounts).toMatchObject({ level: "warn", count: 0 });
    app = build({ publicUrl: "http://localhost:4318" });
    expect((await checks()).https.level).toBe("info");
  });

  it("passes a well configured server and sorts problems first", async () => {
    app = build({ adminToken: "short", adminTokenSource: "env" });
    const res = await call("/api/security", { bearer: "short" });
    expect(res.body.checks[0].level).not.toBe("ok");
    expect(res.body.checks.at(-1).level).toBe("ok");
    expect(res.body.checks.find((c: any) => c.id === "admin_token")).toMatchObject({ level: "warn", data: { length: 5 } });
    app = build();
    const c = await checks();
    expect(c.https.level).toBe("ok");
    expect(c.admin_token.level).toBe("ok");
    expect(JSON.stringify(c)).not.toContain(ADMIN);
  });

  it("recommends scoped tokens after ADMIN_TOKEN is used as a bearer, but not after a dashboard sign-in", async () => {
    db.prepare("DELETE FROM server_state").run();
    await call("/api/auth/login", { method: "POST", body: { token: ADMIN } });
    const session = (await call("/api/auth/login", { method: "POST", body: { token: ADMIN } })).cookie as string;
    expect((await call("/api/security", { cookie: session })).body.checks.find((c: any) => c.id === "owner_bearer").level).toBe(
      "ok",
    );
    expect((await checks()).owner_bearer).toMatchObject({ level: "warn", data: { lastUsedAt: clock } });
  });

  it("finds risky tokens, members and app settings", async () => {
    await admin("/api/access/tokens", { method: "POST", body: { name: "forever", scopes: ["read"], expiresInDays: null } });
    await admin("/api/access/tokens", { method: "POST", body: { name: "broad", scopes: ["read", "write"], expiresInDays: 365 } });
    await join("old@example.com", "admin");
    await admin("/api/access/members", { method: "POST", body: { email: "late@example.com", name: "L", role: "viewer" } });
    await app.request(`/v1/integrations/revenuecat/${appA.id}`, {
      method: "POST",
      headers: { authorization: appA.revenueCat.authorizationHeader },
      body: JSON.stringify({ event: { id: "rc1", type: "INITIAL_PURCHASE", app_user_id: "u" } }),
    });
    await admin(`/api/apps/${appB.id}/privacy`, {
      method: "PUT",
      body: {
        scrub: false,
        scrubKeys: [],
        retention: { analyticsDays: 365, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
      },
    });
    for (let i = 0; i < 6; i++) await call("/api/auth/login", { method: "POST", body: { token: `adm_guess_${i}` } });
    clock += 100 * DAY;
    const c = await checks();
    expect(c.tokens_no_expiry).toMatchObject({ level: "warn", count: 1 });
    expect(c.tokens_unused).toMatchObject({ level: "warn", count: 2 });
    expect(c.tokens_broad).toMatchObject({ level: "info", count: 1 });
    expect(c.team_accounts).toMatchObject({ level: "ok", count: 1 });
    expect(c.inactive_members).toMatchObject({ level: "warn", count: 1 });
    expect(c.expired_invites).toMatchObject({ level: "info", count: 1 });
    expect(c.revenuecat_signature).toMatchObject({ level: "warn", apps: [{ id: appA.id, name: "A" }] });
    expect(c.scrubbing_off).toMatchObject({ level: "warn", apps: [{ id: appB.id, name: "B" }] });
    expect(c.retention_unset).toMatchObject({ level: "info", apps: [{ id: appA.id, name: "A" }] });
    expect(c.failed_logins).toMatchObject({ level: "ok", count: 0 });
  });

  it("warns about repeated failed sign-ins and denied requests", async () => {
    for (let i = 0; i < 6; i++)
      await call("/api/auth/login", { method: "POST", body: { email: `x${i}@example.com`, password: "nope nope" } });
    const { cookie } = await join("v@example.com", "viewer");
    await call(`/api/apps/${appA.id}/rotate-key`, { method: "POST", cookie });
    const c = await checks();
    expect(c.failed_logins).toMatchObject({ level: "warn", count: 6 });
    expect(c.access_denied).toMatchObject({ level: "info", count: 1 });
    expect((await call("/api/security", { cookie })).status).toBe(403);
  });
});
