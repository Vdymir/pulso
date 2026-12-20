import { beforeEach, describe, expect, it } from "bun:test";
import { SESSION_IDLE_MS, SESSION_MAX_MS } from "../src/access.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";

const ADMIN = "adm_test";
const PASSWORD = "correct horse battery";
let clock = 1_700_000_000_000;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;

type Res = { status: number; body: any; cookie: string | null; headers: Headers };

/** Calls the API as a bearer (ADMIN_TOKEN or pat_…), as a session cookie, or anonymously. */
const call = async (
  path: string,
  init: { method?: string; body?: unknown; bearer?: string; cookie?: string; csrf?: boolean } = {},
): Promise<Res> => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.cookie) headers.cookie = init.cookie;
  if (init.csrf ?? true) headers["x-requested-with"] = "pulso";
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const setCookie = res.headers.get("set-cookie");
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    cookie: setCookie ? (setCookie.split(";")[0] as string) : null,
    headers: res.headers,
  };
};
const admin = (path: string, init: Parameters<typeof call>[1] = {}) => call(path, { bearer: ADMIN, ...init });

/** Invites a member and accepts the invitation, returning the session cookie. */
const join = async (email: string, role: string, appIds: string[] | null = null) => {
  const created = await admin("/api/access/members", { method: "POST", body: { email, name: email, role, appIds } });
  expect(created.status).toBe(201);
  const accepted = await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: PASSWORD } });
  expect(accepted.status).toBe(200);
  return { id: created.body.member.id as string, cookie: accepted.cookie as string };
};

let appA: any, appB: any;
beforeEach(async () => {
  clock = 1_700_000_000_000;
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => clock });
  appA = (await admin("/api/apps", { method: "POST", body: { name: "A" } })).body;
  appB = (await admin("/api/apps", { method: "POST", body: { name: "B" } })).body;
});

describe("owner", () => {
  it("keeps full bearer access with ADMIN_TOKEN and rejects anything else", async () => {
    expect((await admin("/api/auth/me")).body).toMatchObject({ kind: "owner", role: "owner", appIds: null });
    expect((await call("/api/apps")).status).toBe(401);
    expect((await call("/api/apps", { bearer: "adm_wrong" })).status).toBe(401);
    expect((await admin("/api/apps")).body[0].revenueCat.authorizationHeader).toStartWith("rcw_");
  });

  it("exchanges ADMIN_TOKEN for an HttpOnly session that dies when the token rotates", async () => {
    const login = await call("/api/auth/login", { method: "POST", body: { token: ADMIN } });
    expect(login.status).toBe(200);
    const header = login.headers.get("set-cookie") as string;
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Secure");
    expect((await call("/api/apps", { cookie: login.cookie as string })).status).toBe(200);

    const rotated = createApp(db, { adminToken: "adm_new", publicUrl: "http://localhost", now: () => clock });
    const res = await rotated.request("/api/apps", { headers: { cookie: login.cookie as string } });
    expect(res.status).toBe(401);
  });

  it("does not open dashboard sessions with API tokens", async () => {
    const { secret } = (await admin("/api/access/tokens", { method: "POST", body: { name: "ci", scopes: ["read"] } })).body;
    expect((await call("/api/auth/login", { method: "POST", body: { token: secret } })).status).toBe(401);
  });
});

describe("sessions", () => {
  it("requires the CSRF header on cookie writes and on sign-in", async () => {
    const { cookie } = await join("ed@example.com", "editor");
    const write = { method: "PUT", body: { type: "boolean", defaultValue: false, enabled: true, rules: [] } };
    expect((await call(`/api/apps/${appA.id}/flags/x`, { ...write, cookie, csrf: false })).status).toBe(403);
    expect((await call(`/api/apps/${appA.id}/flags/x`, { ...write, cookie })).status).toBe(200);
    expect((await call(`/api/apps/${appA.id}/flags`, { cookie, csrf: false })).status).toBe(200);
    expect((await call("/api/auth/login", { method: "POST", body: { token: ADMIN }, csrf: false })).status).toBe(403);
  });

  it("expires after inactivity and after the absolute lifetime", async () => {
    const { cookie } = await join("v@example.com", "viewer");
    clock += SESSION_IDLE_MS - 1000;
    expect((await call("/api/auth/me", { cookie })).status).toBe(200);
    clock += SESSION_IDLE_MS + 1;
    expect((await call("/api/auth/me", { cookie })).status).toBe(401);

    const again = await call("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: PASSWORD } });
    for (let elapsed = 0; elapsed < SESSION_MAX_MS; elapsed += SESSION_IDLE_MS / 2) {
      clock += SESSION_IDLE_MS / 2;
      if (elapsed + SESSION_IDLE_MS / 2 < SESSION_MAX_MS)
        expect((await call("/api/auth/me", { cookie: again.cookie as string })).status).toBe(200);
    }
    expect((await call("/api/auth/me", { cookie: again.cookie as string })).status).toBe(401);
  });

  it("signs out the current session only", async () => {
    await join("a@example.com", "viewer");
    const one = await call("/api/auth/login", { method: "POST", body: { email: "a@example.com", password: PASSWORD } });
    const two = await call("/api/auth/login", { method: "POST", body: { email: "A@Example.com", password: PASSWORD } });
    const out = await call("/api/auth/logout", { method: "POST", cookie: one.cookie as string });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("/api/auth/me", { cookie: one.cookie as string })).status).toBe(401);
    expect((await call("/api/auth/me", { cookie: two.cookie as string })).status).toBe(200);
  });

  it("throttles repeated failed sign-ins per account", async () => {
    await join("b@example.com", "viewer");
    for (let i = 0; i < 5; i++)
      expect(
        (await call("/api/auth/login", { method: "POST", body: { email: "b@example.com", password: "wrong" } })).status,
      ).toBe(401);
    const blocked = await call("/api/auth/login", { method: "POST", body: { email: "b@example.com", password: PASSWORD } });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    clock += 15 * 60_000 + 1;
    expect((await call("/api/auth/login", { method: "POST", body: { email: "b@example.com", password: PASSWORD } })).status).toBe(
      200,
    );
  });
});

describe("members", () => {
  it("uses single-use, expiring invitations and enforces a password length", async () => {
    const created = await admin("/api/access/members", {
      method: "POST",
      body: { email: "New@Example.com", name: "New", role: "viewer" },
    });
    expect(created.body.member).toMatchObject({ email: "new@example.com", status: "invited" });
    expect(JSON.stringify(created.body.member)).not.toContain(created.body.invite);
    expect((await call("/api/auth/invite", { method: "POST", body: { token: created.body.invite } })).body.email).toBe(
      "new@example.com",
    );
    expect(
      (await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: "short" } })).status,
    ).toBe(400);
    expect(
      (await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: PASSWORD } })).status,
    ).toBe(200);
    // Accepting opens a session, so the member list must not say "never signed in".
    expect((await admin("/api/access/members")).body.find((m: any) => m.email === "new@example.com")).toMatchObject({
      status: "active",
      lastLoginAt: clock,
    });
    expect(
      (await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: PASSWORD } })).status,
    ).toBe(404);
    expect(
      (await admin("/api/access/members", { method: "POST", body: { email: "new@example.com", name: "x", role: "viewer" } }))
        .status,
    ).toBe(409);

    const late = await admin("/api/access/members", {
      method: "POST",
      body: { email: "late@example.com", name: "L", role: "viewer" },
    });
    clock += 8 * 86_400_000;
    expect(
      (await call("/api/auth/accept", { method: "POST", body: { token: late.body.invite, password: PASSWORD } })).status,
    ).toBe(404);
  });

  it("limits viewers to reading the apps they were given", async () => {
    const { cookie } = await join("v@example.com", "viewer", [appA.id]);
    expect((await call("/api/auth/me", { cookie })).body).toMatchObject({
      role: "viewer",
      permissions: ["read"],
      appIds: [appA.id],
    });
    const apps = (await call("/api/apps", { cookie })).body;
    expect(apps.map((a: any) => a.id)).toEqual([appA.id]);
    expect(apps[0].revenueCat.authorizationHeader).toBeNull();
    expect((await call("/api/portfolio", { cookie })).body.apps.map((a: any) => a.id)).toEqual([appA.id]);
    expect((await call(`/api/apps/${appA.id}/overview`, { cookie })).status).toBe(200);
    expect((await call(`/api/apps/${appA.id}/funnel`, { method: "POST", cookie, body: { steps: ["a", "b"] } })).status).toBe(200);
    expect((await call(`/api/apps/${appB.id}/overview`, { cookie })).status).toBe(404);
    expect((await call(`/api/apps/${appA.id}/flags/x`, { method: "DELETE", cookie })).status).toBe(403);
    expect((await call(`/api/apps/${appA.id}/rotate-key`, { method: "POST", cookie })).status).toBe(403);
    expect((await call("/api/access/members", { cookie })).status).toBe(403);
  });

  it("lets editors change flags and issues but not app settings, keys or user data", async () => {
    const { cookie } = await join("e@example.com", "editor");
    expect(
      (
        await call(`/api/apps/${appA.id}/flags/f`, {
          method: "PUT",
          cookie,
          body: { type: "boolean", defaultValue: true, enabled: true, rules: [] },
        })
      ).status,
    ).toBe(200);
    expect((await call(`/api/apps/${appA.id}`, { method: "PATCH", cookie, body: { name: "x" } })).status).toBe(403);
    expect((await call("/api/apps", { method: "POST", cookie, body: { name: "x" } })).status).toBe(403);
    expect((await call(`/api/apps/${appA.id}/users/u1`, { method: "DELETE", cookie, body: { confirm: "u1" } })).status).toBe(403);
    expect((await call("/api/access/tokens", { cookie })).status).toBe(403);
  });

  it("gives admins every app and access management", async () => {
    const { cookie } = await join("adm@example.com", "admin", [appA.id]);
    expect((await call("/api/auth/me", { cookie })).body.appIds).toBeNull();
    expect((await call("/api/access/members", { cookie })).body).toHaveLength(1);
    expect((await call("/api/apps", { method: "POST", cookie, body: { name: "C" } })).status).toBe(201);
  });

  it("does not let a member change, reset or remove their own access", async () => {
    const { id, cookie } = await join("self@example.com", "admin");
    expect((await call(`/api/access/members/${id}`, { method: "PATCH", cookie, body: { role: "viewer" } })).status).toBe(409);
    expect((await call(`/api/access/members/${id}/invite`, { method: "POST", cookie })).status).toBe(409);
    expect((await call(`/api/access/members/${id}`, { method: "DELETE", cookie })).status).toBe(409);
    expect((await call(`/api/access/members/${id}`, { method: "PATCH", cookie, body: { name: "Me" } })).status).toBe(200);
  });

  it("signs a member out everywhere when their access changes, is reset or removed", async () => {
    const { id, cookie } = await join("m@example.com", "editor");
    expect((await admin(`/api/access/members/${id}`, { method: "PATCH", body: { name: "Renamed" } })).status).toBe(200);
    expect((await call("/api/auth/me", { cookie })).status).toBe(200);
    expect((await admin(`/api/access/members/${id}`, { method: "PATCH", body: { role: "viewer" } })).body.role).toBe("viewer");
    expect((await call("/api/auth/me", { cookie })).status).toBe(401);

    const second = await call("/api/auth/login", { method: "POST", body: { email: "m@example.com", password: PASSWORD } });
    const reset = await admin(`/api/access/members/${id}/invite`, { method: "POST" });
    expect(reset.body.member.status).toBe("invited");
    expect((await call("/api/auth/me", { cookie: second.cookie as string })).status).toBe(401);
    expect((await call("/api/auth/login", { method: "POST", body: { email: "m@example.com", password: PASSWORD } })).status).toBe(
      401,
    );

    const third = await call("/api/auth/accept", { method: "POST", body: { token: reset.body.invite, password: PASSWORD } });
    expect((await admin(`/api/access/members/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call("/api/auth/me", { cookie: third.cookie as string })).status).toBe(401);
  });

  it("stores no plaintext passwords, invites or session secrets", async () => {
    const created = await admin("/api/access/members", {
      method: "POST",
      body: { email: "s@example.com", name: "S", role: "viewer" },
    });
    const accepted = await call("/api/auth/accept", { method: "POST", body: { token: created.body.invite, password: PASSWORD } });
    const dump = JSON.stringify([db.prepare("SELECT * FROM members").all(), db.prepare("SELECT * FROM auth_sessions").all()]);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain(created.body.invite);
    expect(dump).not.toContain((accepted.cookie as string).split("=")[1]);
    expect(dump).toContain("$argon2id$");
  });
});

describe("API tokens", () => {
  it("are shown once, scoped to apps and permissions, and revocable", async () => {
    const created = await admin("/api/access/tokens", {
      method: "POST",
      body: { name: "MCP", scopes: ["read"], appIds: [appA.id] },
    });
    expect(created.status).toBe(201);
    const { token, secret } = created.body;
    expect(secret).toStartWith("pat_");
    expect(token).toMatchObject({ name: "MCP", scopes: ["read"], appIds: [appA.id], prefix: secret.slice(0, 12) });
    expect(token.expiresAt).toBe(clock + 90 * 86_400_000);
    expect(JSON.stringify((await admin("/api/access/tokens")).body)).not.toContain(secret);
    expect(JSON.stringify(db.prepare("SELECT * FROM api_tokens").all())).not.toContain(secret);

    expect((await call(`/api/apps/${appA.id}/overview`, { bearer: secret, csrf: false })).status).toBe(200);
    expect((await call(`/api/apps/${appB.id}/overview`, { bearer: secret })).status).toBe(404);
    expect((await call(`/api/apps/${appA.id}/flags/x`, { method: "DELETE", bearer: secret })).status).toBe(403);
    expect((await call("/api/access/tokens", { bearer: secret })).status).toBe(403);
    expect((await admin("/api/access/tokens")).body[0].lastUsedAt).toBe(clock);

    expect((await admin(`/api/access/tokens/${token.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/api/apps/${appA.id}/overview`, { bearer: secret })).status).toBe(401);
    expect((await admin("/api/access/tokens")).body).toEqual([]);
  });

  it("can upload source maps without reading data", async () => {
    const { secret } = (
      await admin("/api/access/tokens", { method: "POST", body: { name: "CI", scopes: ["sourcemaps"], appIds: [appA.id] } })
    ).body;
    const map = { release: "1.0.0", platform: "web", file: "app.js", map: { version: 3, sources: [], names: [], mappings: "" } };
    expect((await call(`/api/apps/${appA.id}/maps`, { method: "PUT", bearer: secret, csrf: false, body: map })).status).toBe(204);
    expect((await call(`/api/apps/${appB.id}/maps`, { method: "PUT", bearer: secret, body: map })).status).toBe(404);
    expect((await call(`/api/apps/${appA.id}/overview`, { bearer: secret })).status).toBe(403);
  });

  it("expire, never carry admin rights and reject unknown apps", async () => {
    const { secret } = (
      await admin("/api/access/tokens", { method: "POST", body: { name: "t", scopes: ["read"], expiresInDays: 1 } })
    ).body;
    clock += 86_400_000;
    expect((await call("/api/apps", { bearer: secret })).status).toBe(401);
    expect((await admin("/api/access/tokens", { method: "POST", body: { name: "t", scopes: ["admin"] } })).status).toBe(400);
    expect(
      (await admin("/api/access/tokens", { method: "POST", body: { name: "t", scopes: ["read"], appIds: ["nope"] } })).status,
    ).toBe(400);
    const restricted = (
      await admin("/api/access/tokens", { method: "POST", body: { name: "m", scopes: ["read", "manage"], appIds: [appA.id] } })
    ).body;
    expect((await call("/api/apps", { method: "POST", bearer: restricted.secret, body: { name: "x" } })).status).toBe(403);
    expect((await call(`/api/apps/${appA.id}`, { bearer: restricted.secret })).body.revenueCat.authorizationHeader).toStartWith(
      "rcw_",
    );
  });
});

it("scopes the incident center before sorting, filtering and paging", async () => {
  const path = "/api/portfolio/incidents";
  const issue = db.prepare(
    "INSERT INTO issues(id,app_id,fingerprint,type,message,first_seen,last_seen,status) VALUES(?,?,?,'Crash','private',?,?,?)",
  );
  const event = db.prepare(
    "INSERT INTO errors(id,app_id,issue_id,ts,type,message,fatal,handled,user_key) VALUES(?,?,?,?,'Crash','private',?,0,'u')",
  );
  for (let i = 0; i < 14; i++) {
    const id = String(i);
    const appId = i < 11 ? appB.id : appA.id;
    issue.run(id, appId, id, clock, clock, i === 13 ? "resolved" : i === 11 ? "open" : "regressed");
    event.run(id, appId, id, clock, Number(i !== 12));
  }
  event.run("repeat", appA.id, "11", clock, 0);
  event.run("old", appA.id, "12", clock - 40 * 86400000, 1);
  expect((await call(path)).status).toBe(401);
  expect((await admin(path)).body.more).toBe(true);
  expect((await admin(path + "?page=1")).body.rows).toHaveLength(3);
  expect((await admin(path + "?page=-1")).status).toBe(400);
  const { cookie } = await join("triage@example.com", "viewer", [appA.id]);
  const scoped = (await call(path, { cookie })).body;
  expect(scoped.more).toBe(false);
  expect(scoped.rows).toMatchObject([
    { id: "12", fatal: 0, status: "regressed" },
    { id: "11", users: 1, events: 2, fatal: 1 },
  ]);
  expect(JSON.stringify(scoped)).not.toContain("private");
  expect((await call(path + "?filter=fatal", { cookie })).body.rows).toMatchObject([{ id: "11" }]);
  expect((await call(path + "?filter=regressed", { cookie })).body.rows).toMatchObject([{ id: "12" }]);
});
