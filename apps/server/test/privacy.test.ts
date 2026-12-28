import { nowMillis, shortId } from "../src/util.ts";
import { BunFileSystem } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";
import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { scrub, scrubText } from "../src/privacy.ts";

const ADMIN = "adm_test";
const DAY = 86_400_000;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let created: { id: string; publicKey: string; revenueCat: { authorizationHeader: string } };

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers } as {
    status: number;
    body: any;
    headers: Headers;
  };
};

/** Sends events the way an old SDK or a direct HTTP client would: without client-side redaction. */
const ingest = (events: Record<string, unknown>[], device?: Record<string, unknown>) =>
  app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ device, events: events.map((e, i) => ({ id: `e${i}-${shortId()}`, ts: nowMillis(), ...e })) }),
  });

const settings = (overrides: Record<string, unknown> = {}) => ({
  scrub: true,
  scrubKeys: [],
  retention: { analyticsDays: null, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
  ...overrides,
});

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  created = (await api("/api/apps", { method: "POST", body: { name: "Privacy" } })).body;
});

describe("scrubText", () => {
  it("removes emails, bearer tokens, URL secrets, JWTs and card numbers", () => {
    expect(scrubText("contact ana.p+1@mail.example.co.uk now")).toBe("contact [email] now");
    expect(scrubText("Authorization: Bearer abc.def-123")).toBe("Authorization: Bearer [redacted]");
    expect(scrubText("GET /reset?token=s3cr3t&page=2")).toBe("GET /reset?token=[redacted]&page=2");
    expect(scrubText("jwt eyJhbGciOi.eyJzdWIiOiIx.SflKxwRJSM rest")).toBe("jwt [jwt] rest");
    expect(scrubText("card 4242 4242 4242 4242 ok")).toBe("card [card] ok");
    expect(scrubText("amex 378282246310005")).toBe("amex [card]");
  });

  it("keeps timestamps, IDs and numbers that are not cards", () => {
    expect(scrubText("at 1700000000000")).toBe("at 1700000000000");
    expect(scrubText("order 4242424242424241")).toBe("order 4242424242424241");
    expect(scrubText("build 2024.12.19-rc1")).toBe("build 2024.12.19-rc1");
    // Mach-O image UUIDs in native stacks can end in Luhn-valid digit groups.
    expect(scrubText("at App + 0x4b4 {11111111-2222-3333-4444-555555555555}")).toBe(
      "at App + 0x4b4 {11111111-2222-3333-4444-555555555555}",
    );
    expect(scrubText("card 42424242-4242-4242")).toBe("card [card]");
  });

  it("finds emails and JWTs that follow another one or a word that is not one", () => {
    expect(scrubText("a@b.com1@example.com x@y z@example.com")).toBe("[email][email] x@y [email]");
    expect(scrubText("eyJhbGciOi.no.eyJhbGciOi.eyJzdWIiOi.SflKxw")).toBe("eyJhbGciOi.no.[jwt]");
  });

  it("reads long words once", () => {
    // Milliseconds, and about a minute when the cost grows with the square of the length.
    const started = performance.now();
    for (const piece of ["a", "-eyJ"]) {
      const word = `${piece.repeat(600_000 / piece.length)} @`;
      expect(scrubText(word) === word).toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("scrub", () => {
  it("redacts sensitive keys and extra keys but keeps identifiers", () => {
    const out = scrub(
      {
        userId: "ana@example.com",
        id: "x",
        props: {
          plan: "pro",
          password: "hunter2",
          Email: "a@b.co",
          note: "write to a@b.co",
          homeAddress: "Calle 1",
          list: ["a@b.co"],
        },
      },
      ["address"],
    );
    expect(out).toEqual({
      userId: "ana@example.com",
      id: "x",
      props: {
        plan: "pro",
        password: "[redacted]",
        Email: "[redacted]",
        note: "write to [email]",
        homeAddress: "[redacted]",
        list: ["[email]"],
      },
    });
  });
});

describe("ingest", () => {
  it("scrubs events, errors and device data from clients that did not redact", async () => {
    const res = await ingest(
      [
        {
          kind: "track",
          name: "signup",
          userId: "u1",
          sessionId: "s1",
          props: { email: "a@b.co", referrer: "https://x.test/?token=abc" },
        },
        { kind: "identify", userId: "u1", traits: { phone: "+34 600 000 000", plan: "pro" } },
        {
          kind: "error",
          userId: "u1",
          type: "Error",
          message: "Payment failed for a@b.co with card 4242-4242-4242-4242",
          stack: "at pay (https://app.test/pay?api_key=zzz:1:1)",
          fatal: false,
          extra: { authorization: "Bearer zzz" },
          breadcrumbs: [{ ts: 1, category: "http", message: "POST /login a@b.co" }],
        },
      ],
      { model: "Pixel", owner: "ana@example.com" },
    );
    expect(await res.json()).toEqual({ accepted: 3, rejected: 0 });
    const stored = JSON.stringify([
      db.prepare("SELECT props FROM events").all(),
      db.prepare("SELECT traits FROM users").all(),
      db.prepare("SELECT message, stack, extra, breadcrumbs, device FROM errors").all(),
      db.prepare("SELECT message FROM issues").all(),
    ]);
    for (const leak of ["a@b.co", "ana@example.com", "600 000 000", "4242", "abc", "zzz"]) expect(stored).not.toContain(leak);
    expect(stored).toContain("[email]");
    expect(stored).toContain("Pixel");
    expect((db.prepare("SELECT user_key FROM events").get() as { user_key: string }).user_key).toBe("u1");
  });

  it("stores data as sent when an app turns scrubbing off", async () => {
    expect((await api(`/api/apps/${created.id}/privacy`, { method: "PUT", body: settings({ scrub: false }) })).status).toBe(200);
    await ingest([{ kind: "track", name: "signup", props: { email: "a@b.co" } }]);
    expect(JSON.stringify(db.prepare("SELECT props FROM events").all())).toContain("a@b.co");
  });

  it("scrubs feedback metadata but keeps the message and contact email the person sent", async () => {
    const res = await app.request(`/v1/feedback?key=${created.publicKey}`, {
      method: "POST",
      body: JSON.stringify({
        id: "f1",
        kind: "bug",
        message: "Reach me at a@b.co",
        email: "a@b.co",
        metadata: { token: "t", screen: "home" },
      }),
    });
    expect(res.status).toBe(200);
    expect(db.prepare("SELECT message, email, metadata FROM feedback").get()).toEqual({
      message: "Reach me at a@b.co",
      email: "a@b.co",
      metadata: JSON.stringify({ token: "[redacted]", screen: "home" }),
    });
  });
});

describe("RevenueCat", () => {
  const webhook = (attrs: unknown) =>
    app.request(`/v1/integrations/revenuecat/${created.id}`, {
      method: "POST",
      headers: { authorization: created.revenueCat.authorizationHeader },
      body: JSON.stringify({
        api_version: "1.0",
        event: { id: "rc1", type: "INITIAL_PURCHASE", app_user_id: "u1", price: 9.99, subscriber_attributes: attrs },
      }),
    });

  it("does not store subscriber attributes", async () => {
    expect((await webhook({ $email: { value: "a@b.co" } })).status).toBe(200);
    const { raw } = db.prepare("SELECT raw FROM revenue_events").get() as { raw: string };
    expect(raw).not.toContain("a@b.co");
    expect(JSON.parse(raw).event).toMatchObject({ id: "rc1", app_user_id: "u1" });
  });

  it("removes attributes already stored when the database opens", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pulso-privacy-" });
        const file = `${dir}/old.db`;
        const old = openDb(file);
        old
          .prepare("INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_a', 'rcw', 0)")
          .run();
        old
          .prepare("INSERT INTO revenue_events (id, app_id, type, ts, raw, received_at) VALUES ('r', 'a', 'RENEWAL', 0, ?, 0)")
          .run('{"event":{"id":"r","subscriber_attributes":{"$email":{"value":"a@b.co"}}}}');
        old.close();
        const reopened = openDb(file);
        expect((reopened.prepare("SELECT raw FROM revenue_events").get() as { raw: string }).raw).toBe('{"event":{"id":"r"}}');
        reopened.close();
      }).pipe(Effect.scoped, Effect.provide(BunFileSystem.layer)),
    );
  });
});

describe("retention", () => {
  const old = nowMillis() - 40 * DAY;
  const recent = nowMillis() - DAY;
  const seed = () => {
    const a = created.id;
    for (const [id, ts] of [
      ["old", old],
      ["new", recent],
    ] as const) {
      db.prepare(
        "INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key) VALUES (?, ?, 'track', 'x', ?, ?, 'u')",
      ).run(id, a, ts, ts);
      db.prepare("INSERT INTO sessions (app_id, id, started_at, last_seen) VALUES (?, ?, ?, ?)").run(a, id, ts, ts);
      db.prepare("INSERT INTO perf (id, app_id, ts, name, value, unit) VALUES (?, ?, ?, 'p', 1, 'ms')").run(id, a, ts);
      db.prepare("INSERT INTO users (app_id, user_id, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(a, id, ts, ts);
      db.prepare(
        "INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen, count) VALUES (?, ?, ?, 'E', 'm', ?, ?, 1)",
      ).run(id, a, id, ts, ts);
      db.prepare(
        "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled) VALUES (?, ?, ?, ?, 'E', 'm', 0, 1)",
      ).run(id, a, id, ts);
      db.prepare(
        "INSERT INTO feedback (id, app_id, kind, message, screenshot, created_at) VALUES (?, ?, 'bug', 'm', 'png', ?)",
      ).run(id, a, ts);
      db.prepare("INSERT INTO revenue_events (id, app_id, type, ts, raw, received_at) VALUES (?, ?, 'RENEWAL', ?, '{}', ?)").run(
        id,
        a,
        ts,
        ts,
      );
    }
  };
  const ids = (table: string) => (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

  it("keeps everything until a period is chosen", async () => {
    seed();
    expect((await api(`/api/apps/${created.id}/privacy`)).body).toMatchObject(settings({ lastSweepAt: null }));
    await Effect.runPromise(app.privacy.sweep());
    expect(ids("events")).toEqual(["new", "old"]);
  });

  it("deletes only data older than each period as soon as it is saved", async () => {
    seed();
    const res = await api(`/api/apps/${created.id}/privacy`, {
      method: "PUT",
      body: settings({
        retention: { analyticsDays: 30, errorsDays: 30, feedbackDays: null, screenshotDays: 30, revenueDays: null },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toMatchObject({
      events: 1,
      sessions: 1,
      perf: 1,
      users: 1,
      errors: 1,
      issues: 1,
      screenshots: 1,
      feedback: 0,
    });
    for (const table of ["events", "sessions", "perf", "errors", "issues"]) expect(ids(table)).toEqual(["new"]);
    expect(ids("feedback")).toEqual(["new", "old"]);
    expect(db.prepare("SELECT id, screenshot FROM feedback ORDER BY id").all()).toEqual([
      { id: "new", screenshot: "png" },
      { id: "old", screenshot: null },
    ]);
    expect(ids("revenue_events")).toEqual(["new", "old"]);
    expect(res.body.lastSweepAt).toBeGreaterThan(0);

    await api(`/api/apps/${created.id}/privacy`, {
      method: "PUT",
      body: settings({ retention: { analyticsDays: 30, errorsDays: 30, feedbackDays: 30, screenshotDays: 30, revenueDays: 30 } }),
    });
    expect(ids("feedback")).toEqual(["new"]);
    expect(ids("revenue_events")).toEqual(["new"]);
  });

  it("answers other requests while it deletes a long history", async () => {
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
       INSERT INTO events (id, app_id, kind, name, ts, received_at) SELECT 'e' || i, ?, 'track', 'x', ?, ? FROM n`,
    ).run(created.id, old, old);
    const left = () => (db.prepare("SELECT count(*) n FROM events").get() as { n: number }).n;
    const seen: number[] = [];
    const saved = api(`/api/apps/${created.id}/privacy`, {
      method: "PUT",
      body: settings({
        retention: { analyticsDays: 30, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
      }),
    }).then((res) => (seen.push(-1), res));
    while (!seen.includes(-1)) {
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(left());
    }
    expect((await saved).body.deleted.events).toBe(12_000);
    expect(left()).toBe(0);
    // Another task ran between two chunks and saw the sweep half done.
    expect(seen.some((n) => n > 0 && n < 12_000)).toBe(true);
  });

  it("validates periods and needs the manage permission to change them", async () => {
    const short = settings({
      retention: { analyticsDays: 1, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
    });
    expect((await api(`/api/apps/${created.id}/privacy`, { method: "PUT", body: short })).status).toBe(400);
    expect(
      (await api(`/api/apps/${created.id}/privacy`, { method: "PUT", body: settings({ scrubKeys: ["bad key"] }) })).status,
    ).toBe(400);
    const { secret } = (await api("/api/access/tokens", { method: "POST", body: { name: "r", scopes: ["read", "write"] } })).body;
    expect((await api(`/api/apps/${created.id}/privacy`, { bearer: secret })).status).toBe(200);
    expect((await api(`/api/apps/${created.id}/privacy`, { method: "PUT", bearer: secret, body: settings() })).status).toBe(403);
  });
});

describe("export", () => {
  it("returns everything about one user, including anonymous activity, and nothing about others", async () => {
    await ingest([
      { kind: "track", name: "open", anonymousId: "anon1", sessionId: "s1" },
      { kind: "identify", userId: "u1", anonymousId: "anon1", traits: { plan: "pro" } },
      { kind: "track", name: "buy", userId: "u1", sessionId: "s1", props: { sku: "a" } },
      { kind: "error", userId: "u1", type: "E", message: "boom", fatal: false },
      { kind: "track", name: "other", userId: "u2" },
    ]);
    const res = await api(`/api/apps/${created.id}/users/u1/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(`pulso-${created.id}-u1.json`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.body).toMatchObject({ user: "u1", profile: { user_id: "u1", traits: { plan: "pro" } } });
    expect(res.body.events.map((e: any) => e.name).sort()).toEqual(["buy", "open"]);
    expect(res.body.events.find((e: any) => e.name === "buy").props).toEqual({ sku: "a" });
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.anonymousIds.map((r: any) => r.anonymous_id)).toEqual(["anon1"]);
    expect(JSON.stringify(res.body)).not.toContain("other");

    const { secret } = (await api("/api/access/tokens", { method: "POST", body: { name: "r", scopes: ["read", "write"] } })).body;
    expect((await api(`/api/apps/${created.id}/users/u1/export`, { bearer: secret })).status).toBe(403);
  });
});
