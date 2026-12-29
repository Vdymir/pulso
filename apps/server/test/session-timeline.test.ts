import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let created: { id: string; publicKey: string };
const T0 = nowMillis() - 3_600_000;

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

const ingest = async (events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: shortId(), ...e })) }),
  });
  expect(res.status).toBe(200);
};

const feedback = async (body: Record<string, unknown>) => {
  const res = await app.request(`/v1/feedback?key=${created.publicKey}`, { method: "POST", body: JSON.stringify(body) });
  expect(res.status).toBe(200);
};

const base = (over: Record<string, unknown>) => ({
  anonymousId: "a1",
  sessionId: "s1",
  ctx: { platform: "ios", appVersion: "1.0" },
  ...over,
});
const path = (user: string, session: string, query = "") =>
  `/api/apps/${created.id}/users/${encodeURIComponent(user)}/sessions/${encodeURIComponent(session)}${query}`;

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  created = (await api("/api/apps", { method: "POST", body: { name: "Sessions" } })).body;
  await ingest([
    base({ kind: "session_start", ts: T0 }),
    base({ kind: "screen", name: "Home", ts: T0 + 1000 }),
    base({ kind: "identify", userId: "u1", ts: T0 + 2000 }),
    base({ kind: "track", name: "add_to_cart", props: { sku: "a" }, userId: "u1", ts: T0 + 3000 }),
    base({ kind: "perf", name: "app_start", value: 812, unit: "ms", userId: "u1", ts: T0 + 3000 }),
    base({
      kind: "error",
      type: "TypeError",
      message: "x is undefined",
      fatal: false,
      handled: true,
      userId: "u1",
      ts: T0 + 4000,
    }),
    // A crash from the previous run, reported detached: no session ID. It must never appear in s1.
    {
      kind: "error",
      type: "SIGABRT",
      message: "abort",
      fatal: true,
      handled: false,
      anonymousId: "a1",
      userId: "u1",
      ts: T0 + 5000,
    },
    // Someone else signs in on the same session ID: their rows stay out of u1's drill-down.
    base({ kind: "track", name: "other_person", userId: "u2", anonymousId: "a2", ts: T0 + 6000 }),
    // Another session of u1.
    base({ kind: "track", name: "later", userId: "u1", sessionId: "s2", ts: T0 + 60_000 }),
  ]);
  await feedback({
    id: shortId(),
    kind: "bug",
    message: "Cart is broken",
    email: "ana@example.com",
    anonymousId: "a1",
    userId: "u1",
    sessionId: "s1",
  });
});

describe("session timeline", () => {
  it("merges the user's events, screens, errors, performance and feedback chronologically", async () => {
    const { status, body } = await api(path("u1", "s1"));
    expect(status).toBe(200);
    expect(body.items.map((i: { kind: string; title: string }) => `${i.kind}:${i.title}`)).toEqual([
      "screen:Home",
      "track:add_to_cart",
      "perf:app_start",
      "error:TypeError: x is undefined",
      "feedback:bug: Cart is broken",
    ]);
    const perf = body.items.find((i: { kind: string }) => i.kind === "perf");
    expect(perf.detail).toBe("812 ms");
    expect(body.items.find((i: { kind: string }) => i.kind === "error").ref).toBeString();
    expect(body.counts).toMatchObject({ total: 5, screen: 1, track: 1, perf: 1, error: 1, crash: 0, feedback: 1 });
    expect(body.next).toBeNull();
    // Feedback contact details and screenshots never leave through the timeline.
    expect(JSON.stringify(body)).not.toContain("ana@example.com");
  });

  it("never places a detached crash in the session, but counts it inside the session window", async () => {
    const { body } = await api(path("u1", "s1"));
    expect(body.items.some((i: { kind: string }) => i.kind === "crash")).toBe(false);
    expect(body.detachedCrashes).toBe(1);
    // The stored session row followed u2, who signed in last on this session ID, so it is not u1's to show.
    expect(body.session).toBeNull();
    expect(body.window).toEqual({ from: T0 + 1000, to: body.items.at(-1).ts });
  });

  it("keeps another person's rows on a shared session ID out", async () => {
    const own = await api(path("u1", "s1"));
    expect(JSON.stringify(own.body.items)).not.toContain("other_person");
    const other = await api(path("u2", "s1"));
    expect(other.status).toBe(200);
    expect(other.body.items.map((i: { title: string }) => i.title)).toEqual(["other_person"]);
    expect(other.body.detachedCrashes).toBe(0);
    expect(other.body.session).toMatchObject({ id: "s1", platform: "ios", crashed: false });
    expect((await api(path("nobody", "s1"))).status).toBe(404);
    expect((await api(path("u1", "missing"))).status).toBe(404);
  });

  it("pages forward with a bounded size and a stable cursor", async () => {
    const seen: string[] = [];
    let query = "?limit=2";
    for (let i = 0; i < 5; i++) {
      const { body } = await api(path("u1", "s1", query));
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items.map((x: { key: string }) => x.key));
      if (!body.next) break;
      query = `?limit=2&afterTs=${body.next.ts}&afterKey=${encodeURIComponent(body.next.key)}`;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect((await api(path("u1", "s1", "?afterTs=1"))).status).toBe(400);
    expect((await api(path("u1", "s1", "?limit=99999"))).body.items).toHaveLength(5);
  });

  it("lists the user's sessions, newest first", async () => {
    const { body } = await api(`/api/apps/${created.id}/users/u1/sessions`);
    expect(body.sessions.map((s: { id: string }) => s.id)).toEqual(["s2", "s1"]);
    // s1 counts only u1's own rows, and the detached crash does not mark it as crashed.
    expect(body.sessions[1]).toMatchObject({ items: 5, crashed: false, platform: "ios", appVersion: "1.0" });
    expect(body.truncated).toBe(false);
  });

  it("is gone after the user is erased", async () => {
    expect((await api(`/api/apps/${created.id}/users/u1`, { method: "DELETE", body: { confirm: "u1" } })).status).toBe(204);
    expect((await api(path("u1", "s1"))).status).toBe(404);
    expect((await api(`/api/apps/${created.id}/users/u1/sessions`)).body.sessions).toEqual([]);
    // The other person's activity on the shared session ID is theirs, and stays.
    expect((await api(path("u2", "s1"))).body.counts.total).toBe(1);
  });

  it("counts a redelivered event once in the session summary", async () => {
    // The SDK resends a batch when it gets no clear answer, so the same event IDs can arrive twice.
    const batch = [
      base({ id: "evt_retry_1", kind: "screen", name: "Home", userId: "u1", sessionId: "s3", ts: T0 + 120_000 }),
      base({ id: "evt_retry_2", kind: "track", name: "tap", userId: "u1", sessionId: "s3", ts: T0 + 121_000 }),
    ];
    for (let delivery = 0; delivery < 2; delivery++) {
      const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
        method: "POST",
        body: JSON.stringify({ events: batch }),
      });
      expect(res.status).toBe(200);
    }
    const { body } = await api(path("u1", "s3"));
    expect(body.counts).toMatchObject({ total: 2, screen: 1, track: 1 });
    expect(body.session).toMatchObject({ id: "s3", events: 2 });
  });
});

it("looks up session activity by user even when session IDs are indexed", async () => {
  const prepare = db.prepare.bind(db);
  const plans: string[] = [];
  db.prepare = (sql: string) => {
    if (sql.includes("SUM(n) items")) {
      for (const row of prepare("EXPLAIN QUERY PLAN " + sql).all()) plans.push(String(row.detail));
    }
    return prepare(sql);
  };
  const { sessionTimelines } = await import("../src/session-timeline.ts");
  sessionTimelines(db, {
    exists: () => false,
    trace: () => ({ spans: [], omitted: 0 }),
    reached: () => new Map(),
    present: () => new Set(),
  }).list(created.id, "alice");
  for (const table of ["events", "errors", "perf"])
    expect(plans).toContainEqual(expect.stringContaining(table + "_app_user (app_id=? AND user_key=?)"));
});
