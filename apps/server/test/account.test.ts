import { beforeEach, describe, expect, it } from "bun:test";
import { SESSION_IDLE_MS } from "../src/access.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";

const ADMIN = "adm_test";
const OLD = "correct horse battery";
const NEW = "staple battery horse";
const EMAIL = "ana@example.com";
let clock: number;
let db: ReturnType<typeof openDb>;
let app: ReturnType<typeof createApp>;

const call = async (path: string, init: { method?: string; body?: unknown; bearer?: string; cookie?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      "x-requested-with": "pulso",
      ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
      ...(init.cookie ? { cookie: init.cookie } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
  };
};
const signIn = (password: string, email = EMAIL) => call("/api/auth/login", { method: "POST", body: { email, password } });
const signInOwner = async () => (await call("/api/auth/login", { method: "POST", body: { token: ADMIN } })).cookie;
const change = (cookie: string, current: string, password: string) =>
  call("/api/auth/password", { method: "POST", cookie, body: { current, password } });
const others = (cookie: string, method = "GET") => call("/api/auth/sessions/others", { method, cookie });
const alive = async (cookie: string) => (await call("/api/auth/me", { cookie })).status === 200;
const actions = async () =>
  (await call("/api/audit?action=auth", { bearer: ADMIN })).body.entries.map((e: any) => [e.action, e.details]);

const join = async (email: string) => {
  const { body } = await call("/api/access/members", {
    method: "POST",
    bearer: ADMIN,
    body: { email, name: email, role: "viewer", appIds: null },
  });
  return (await call("/api/auth/accept", { method: "POST", body: { token: body.invite, password: OLD } })).cookie;
};

let ana: string;
beforeEach(async () => {
  clock = 1_700_000_000_000;
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "http://localhost", now: () => clock });
  ana = await join(EMAIL);
});

describe("password", () => {
  it("changes with the current one and closes only the other sessions of that member", async () => {
    const phone = (await signIn(OLD)).cookie;
    const [bob, owner] = [await join("bob@example.com"), await signInOwner()];
    expect((await change(ana, OLD, NEW)).status).toBe(204);
    expect(await Promise.all([ana, phone, bob, owner].map(alive))).toEqual([true, false, true, true]);
    expect((await signIn(OLD)).status).toBe(401);
    expect((await signIn(NEW)).status).toBe(200);
    expect((await signIn(OLD, "bob@example.com")).status).toBe(200);
  });

  it("stays the same with a wrong current password or a short new one", async () => {
    const phone = (await signIn(OLD)).cookie;
    expect(await change(ana, "not the password", NEW)).toMatchObject({
      status: 403,
      body: { error: "The current password is wrong" },
    });
    expect(await change(ana, OLD, "short")).toMatchObject({ status: 400, body: { error: "Use at least 12 characters" } });
    expect(await alive(phone)).toBe(true);
    expect((await signIn(OLD)).status).toBe(200);
  });

  it("shares the limit of failed sign-ins", async () => {
    for (let i = 0; i < 3; i++) await change(ana, "not the password", NEW);
    for (let i = 0; i < 2; i++) await signIn("not the password");
    expect((await change(ana, OLD, NEW)).status).toBe(429);
    expect((await signIn(OLD)).status).toBe(429);
    clock += 15 * 60_000 + 1;
    expect((await change(ana, OLD, NEW)).status).toBe(204);
  });

  it("is only for members signed in to the dashboard", async () => {
    const { secret } = (
      await call("/api/access/tokens", { method: "POST", bearer: ADMIN, body: { name: "ci", scopes: ["read", "write"] } })
    ).body;
    const body = { current: ADMIN, password: NEW };
    expect((await call("/api/auth/password", { method: "POST", bearer: secret, body })).status).toBe(403);
    expect((await call("/api/auth/password", { method: "POST", bearer: ADMIN, body })).status).toBe(403);
    expect((await change(await signInOwner(), ADMIN, NEW)).status).toBe(400);
    expect((await call("/api/auth/password", { method: "POST", body })).status).toBe(401);
  });
});

describe("other sessions", () => {
  it("counts and closes the ones of the same member", async () => {
    const bob = await join("bob@example.com");
    const phone = (await signIn(OLD)).cookie;
    const laptop = (await signIn(OLD)).cookie;
    expect((await others(ana)).body).toEqual({ count: 2 });
    expect((await others(bob)).body).toEqual({ count: 0 });
    expect((await others(ana, "DELETE")).body).toEqual({ closed: 2 });
    expect((await others(ana)).body).toEqual({ count: 0 });
    expect(await Promise.all([ana, phone, laptop, bob].map(alive))).toEqual([true, false, false, true]);
  });

  it("covers every session opened with the admin token, and no member", async () => {
    const [mine, theirs] = [await signInOwner(), await signInOwner()];
    expect((await others(mine, "DELETE")).body).toEqual({ closed: 1 });
    expect(await Promise.all([mine, theirs, ana].map(alive))).toEqual([true, false, true]);
  });

  it("does not count sessions that already ended", async () => {
    await signIn(OLD);
    clock += SESSION_IDLE_MS / 2;
    expect((await others(ana)).body).toEqual({ count: 1 });
    clock += SESSION_IDLE_MS / 2 + 1;
    expect((await others(ana)).body).toEqual({ count: 0 });
  });

  it("refuses bearer credentials", async () => {
    expect((await call("/api/auth/sessions/others", { method: "DELETE", bearer: ADMIN })).status).toBe(403);
    expect((await call("/api/auth/sessions/others", { bearer: ADMIN })).status).toBe(403);
  });
});

it("records each change in the audit log, without passwords", async () => {
  await signIn(OLD);
  await change(ana, "not the password", NEW);
  await others(ana, "DELETE");
  await change(ana, OLD, NEW);
  expect((await actions()).slice(0, 3)).toEqual([
    ["auth.password_changed", null],
    ["auth.sessions_closed", { closed: 1 }],
    ["auth.password_failed", null],
  ]);
  const dump = JSON.stringify(db.prepare("SELECT * FROM audit_log").all());
  for (const secret of [OLD, NEW, "not the password"]) expect(dump).not.toContain(secret);
});
