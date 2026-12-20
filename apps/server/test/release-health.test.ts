import { beforeEach, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
const HOUR = 3_600_000;
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;

const api = async (path: string) => {
  const res = await app.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });
  return { status: res.status, body: (await res.json()) as any };
};

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Demo" }),
  });
  appId = ((await res.json()) as { id: string }).id;
});

let seq = 0;
const session = (o: {
  user: string | null;
  platform?: string | null;
  version?: string | null;
  crashed?: boolean;
  at?: number;
}) => {
  const id = `s${++seq}`;
  const at = o.at ?? nowMillis() - 2 * HOUR;
  db.prepare(
    `INSERT INTO sessions (app_id, id, user_key, platform, app_version, started_at, last_seen, crashed) VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    appId,
    id,
    o.user,
    o.platform === undefined ? "ios" : o.platform,
    o.version === undefined ? "1.0.0" : o.version,
    at,
    at + 1000,
    o.crashed ? 1 : 0,
  );
  return id;
};
const issue = (release: string | null) => {
  const id = `i${++seq}`;
  const at = nowMillis() - HOUR;
  db.prepare(
    `INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen, first_release, last_release) VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(id, appId, id, "Crash", "boom", at, at, release, release);
  return id;
};
const error = (o: {
  issue: string;
  session?: string | null;
  user?: string | null;
  version?: string;
  platform?: string;
  fatal?: boolean;
}) =>
  db
    .prepare(
      `INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, session_id, user_key, platform, app_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `e${++seq}`,
      appId,
      o.issue,
      nowMillis() - HOUR,
      "Crash",
      "boom",
      o.fatal === false ? 0 : 1,
      0,
      o.session ?? null,
      o.user ?? null,
      o.platform ?? "ios",
      o.version ?? "1.0.0",
    );
const purchase = (user: string, price = 9.99, environment = "PRODUCTION") =>
  db
    .prepare(
      `INSERT INTO revenue_events (id, app_id, type, app_user_id, user_key, price_usd, environment, ts, raw, received_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(`r${++seq}`, appId, "INITIAL_PURCHASE", user, user, price, environment, nowMillis() - 3 * HOUR, "{}", nowMillis());

const releaseOf = (body: any, platform: string, version: string) =>
  body.platforms.find((p: any) => p.platform === platform)?.releases.find((r: any) => r.version === version);

it("requires a token and an existing app", async () => {
  expect((await app.request(`/api/apps/${appId}/release-health`)).status).toBe(401);
  expect((await api(`/api/apps/missing/release-health`)).status).toBe(404);
  const empty = await api(`/api/apps/${appId}/release-health?days=7`);
  expect(empty.status).toBe(200);
  expect(empty.body).toMatchObject({ platforms: [], coverage: { sessions: 0, fatalReports: 0, fatalLinkage: null } });
});

it("compares versions per platform and flags a significant crash-free regression", async () => {
  for (let i = 0; i < 100; i++) session({ user: `old${i}`, version: "1.0.0", crashed: i < 1 });
  for (let i = 0; i < 100; i++) session({ user: `new${i}`, version: "1.1.0", crashed: i < 12 });
  for (let i = 0; i < 40; i++) session({ user: `and${i}`, platform: "android", version: "1.1.0" });
  const { body } = await api(`/api/apps/${appId}/release-health?days=7`);
  expect(body.platforms.map((p: any) => p.platform)).toEqual(["ios", "android"]);
  const ios = body.platforms[0];
  expect(ios.releases.map((r: any) => r.version)).toEqual(["1.1.0", "1.0.0"]);
  expect(ios.regressions).toBe(1);
  expect(releaseOf(body, "ios", "1.0.0")).toMatchObject({ crashFreeSessions: 0.99, comparison: { verdict: "baseline" } });
  expect(releaseOf(body, "ios", "1.1.0")).toMatchObject({
    sessions: 100,
    crashedSessions: 12,
    crashFreeSessions: 0.88,
    crashFreeUsers: 0.88,
    adoption: 0.5,
    comparison: { baseline: "1.0.0", verdict: "regressed", sessionsDelta: -0.11 },
  });
  // Android has a single version: nothing to compare and full adoption.
  expect(releaseOf(body, "android", "1.1.0")).toMatchObject({ adoption: 1, comparison: { verdict: "baseline" } });
});

it("orders versions numerically and refuses to judge small samples", async () => {
  for (let i = 0; i < 50; i++) session({ user: `a${i}`, version: "1.9.0" });
  for (let i = 0; i < 5; i++) session({ user: `b${i}`, version: "1.10.0", crashed: true });
  session({ user: "c", version: null });
  const { body } = await api(`/api/apps/${appId}/release-health`);
  expect(body.platforms[0].releases.map((r: any) => r.version)).toEqual(["1.10.0", "1.9.0", "unknown"]);
  expect(releaseOf(body, "ios", "1.10.0").comparison.verdict).toBe("insufficient");
  expect(releaseOf(body, "ios", "unknown").comparison.verdict).toBe("insufficient");
  expect(body.coverage).toMatchObject({ sessions: 56, versionedSessions: 55, versionCoverage: 0.9821 });
});

it("measures adoption from each user's latest session", async () => {
  session({ user: "u1", version: "1.0.0", at: nowMillis() - 5 * HOUR });
  session({ user: "u1", version: "1.1.0", at: nowMillis() - 2 * HOUR });
  session({ user: "u2", version: "1.0.0" });
  const { body } = await api(`/api/apps/${appId}/release-health`);
  expect(releaseOf(body, "ios", "1.1.0")).toMatchObject({ users: 1, adoption: 0.5 });
  expect(releaseOf(body, "ios", "1.0.0")).toMatchObject({ users: 2, adoption: 0.5 });
  expect(body.platforms[0].users).toBe(2);
});

it("keeps detached native crashes out of crash-free rates and counts them apart", async () => {
  const s = session({ user: "u1", crashed: true });
  session({ user: "u2" });
  const crash = issue("1.0.0");
  error({ issue: crash, session: s, user: "u1" });
  error({ issue: crash, session: null, user: "u2" }); // collected on the next launch, no session
  error({ issue: crash, session: "never-arrived", user: "u3" }); // its session never reached the server
  error({ issue: crash, session: null, user: "u4", version: "0.9.0" }); // a version seen only through crashes
  error({ issue: crash, session: s, user: "u1", fatal: false });
  const { body } = await api(`/api/apps/${appId}/release-health`);
  expect(releaseOf(body, "ios", "1.0.0")).toMatchObject({
    sessions: 2,
    crashedSessions: 1,
    crashFreeSessions: 0.5,
    errors: 4,
    fatal: { linked: 1, unlinked: 2, unlinkedUsers: 2 },
    newIssues: 1,
  });
  expect(releaseOf(body, "ios", "0.9.0")).toMatchObject({ sessions: 0, crashFreeSessions: null, fatal: { unlinked: 1 } });
  expect(body.coverage).toMatchObject({
    fatalReports: 4,
    linkedFatal: 1,
    unlinkedFatal: 3,
    unlinkedFatalUsers: 3,
    fatalLinkage: 0.25,
  });
  expect(body.platforms[0].unlinkedFatal).toBe(3);
});

it("counts production buyers hurt by a release, through sessions or detached reports", async () => {
  purchase("payer1");
  purchase("payer2");
  purchase("payer3");
  purchase("sandbox", 9.99, "SANDBOX");
  purchase("refunded", 0);
  const crashed = session({ user: "payer1", crashed: true });
  session({ user: "payer2" });
  session({ user: "payer3" });
  session({ user: "sandbox", crashed: true });
  session({ user: "refunded", crashed: true });
  const crash = issue("1.0.0");
  error({ issue: crash, session: crashed, user: "payer1" });
  error({ issue: crash, session: null, user: "payer2" });
  const { body } = await api(`/api/apps/${appId}/release-health`);
  expect(releaseOf(body, "ios", "1.0.0").buyers).toEqual({ users: 3, affected: 2 });
  expect(body.buyers).toEqual({ affected: 2 });
});

it("attributes stability to the version on each row and respects the period", async () => {
  session({ user: "u1", version: "2.0.0", at: nowMillis() - 40 * 24 * HOUR, crashed: true });
  session({ user: "u1", version: "2.1.0" });
  const { body } = await api(`/api/apps/${appId}/release-health?days=7`);
  expect(body.platforms[0].releases.map((r: any) => r.version)).toEqual(["2.1.0"]);
  expect(releaseOf(body, "ios", "2.1.0")).toMatchObject({ crashFreeSessions: 1, crashFreeUsers: 1 });
});
