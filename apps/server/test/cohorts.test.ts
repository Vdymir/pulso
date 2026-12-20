import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { compile, definitionSchema, MAX_CONDITIONS } from "../src/cohorts.ts";
import { openDb } from "../src/db.ts";
import { DAY, nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let created: { id: string; publicKey: string };
let now: number;

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON responses
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

const ingest = async (appKey: string, events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${appKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: `e-${shortId()}`, ts: now, ...e })) }),
  });
  expect(res.status).toBe(200);
};

/** One user with a session `daysAgo` days back on `platform`, plus optional events and traits. */
const user = (
  userId: string,
  options: { daysAgo?: number; platform?: string; version?: string; traits?: Record<string, unknown>; events?: string[] } = {},
) => {
  const ts = now - (options.daysAgo ?? 0) * DAY;
  const base = {
    userId,
    sessionId: `s-${userId}-${ts}`,
    ts,
    ctx: { platform: options.platform ?? "ios", appVersion: options.version ?? "1.0.0" },
  };
  return [
    { ...base, kind: "session_start" },
    ...(options.traits ? [{ ...base, kind: "identify", traits: options.traits }] : []),
    ...(options.events ?? []).map((name) => ({
      ...base,
      kind: "track",
      name,
      props: { plan: name === "upgrade" ? "pro" : "free" },
    })),
  ];
};

const definition = (conditions: unknown[], extra: Record<string, unknown> = {}) => ({
  match: "all",
  activeDays: 30,
  conditions,
  ...extra,
});
const preview = async (conditions: unknown[], extra: Record<string, unknown> = {}, appId = created.id) => {
  const res = await api(`/api/apps/${appId}/cohorts/preview`, {
    method: "POST",
    body: { definition: definition(conditions, extra), limit: 100 },
  });
  expect(res.status).toBe(200);
  return (res.body.members as { userKey: string }[]).map((m) => m.userKey).sort();
};

beforeEach(async () => {
  now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid", now: () => now });
  created = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body;
  await ingest(created.publicKey, [
    ...user("ana", { platform: "ios", traits: { plan: "pro", country: "ES", age: 34 }, events: ["upgrade", "open", "open"] }),
    ...user("ben", { platform: "android", version: "2.0.0", traits: { plan: "free", country: "MX", age: 19 }, events: ["open"] }),
    ...user("cai", { platform: "web", daysAgo: 3, traits: { plan: "free", email_domain: "example.invalid" } }),
    ...user("dan", { platform: "ios", daysAgo: 60, events: ["upgrade"] }),
  ]);
  // Ingest clamps timestamps to the last 30 days, so move Dan's activity back by hand.
  db.prepare("UPDATE sessions SET started_at = started_at - 30 * ?, last_seen = last_seen - 30 * ? WHERE user_key = 'dan'").run(
    DAY,
    DAY,
  );
  db.prepare("UPDATE events SET ts = ts - 30 * ? WHERE user_key = 'dan'").run(DAY);
  // Ana bought something in production, Ben only in the sandbox.
  const insert = db.prepare(
    "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, environment, ts, raw, received_at) VALUES (?, ?, 'INITIAL_PURCHASE', ?, ?, ?, ?, '{}', ?)",
  );
  insert.run("r1", created.id, "ana", 9.99, "PRODUCTION", now - DAY, now);
  insert.run("r2", created.id, "ben", 9.99, "SANDBOX", now - DAY, now);
});

describe("segmentation", () => {
  it("filters by traits", async () => {
    expect(await preview([{ type: "trait", key: "plan", op: "eq", value: "pro" }])).toEqual(["ana"]);
    expect(await preview([{ type: "trait", key: "plan", op: "neq", value: "pro" }])).toEqual(["ben", "cai"]);
    expect(await preview([{ type: "trait", key: "age", op: "gt", value: 20 }])).toEqual(["ana"]);
    expect(await preview([{ type: "trait", key: "age", op: "lt", value: 20 }])).toEqual(["ben"]);
    expect(await preview([{ type: "trait", key: "email_domain", op: "exists" }])).toEqual(["cai"]);
    expect(await preview([{ type: "trait", key: "email_domain", op: "not_exists" }])).toEqual(["ana", "ben"]);
    expect(await preview([{ type: "trait", key: "country", op: "contains", value: "x" }])).toEqual(["ben"]);
  });

  it("filters by platform, version and first seen within the active window", async () => {
    expect(await preview([{ type: "platform", op: "eq", value: "ios" }])).toEqual(["ana"]);
    expect(await preview([{ type: "platform", op: "eq", value: "ios" }], { activeDays: 90 })).toEqual(["ana", "dan"]);
    expect(await preview([{ type: "platform", op: "neq", value: "ios" }])).toEqual(["ben", "cai"]);
    expect(await preview([{ type: "app_version", op: "eq", value: "2.0.0" }])).toEqual(["ben"]);
    expect(await preview([{ type: "first_seen", op: "within", days: 2 }])).toEqual(["ana", "ben"]);
    expect(await preview([{ type: "first_seen", op: "before", days: 2 }])).toEqual(["cai"]);
  });

  it("filters by behavior: event counts, event properties and purchases", async () => {
    expect(await preview([{ type: "event", op: "did", name: "open", days: 7 }])).toEqual(["ana", "ben"]);
    expect(await preview([{ type: "event", op: "did", name: "open", count: 2, days: 7 }])).toEqual(["ana"]);
    expect(await preview([{ type: "event", op: "did_not", name: "open", count: 2, days: 7 }])).toEqual(["ben", "cai"]);
    expect(await preview([{ type: "event", op: "did_not", name: "upgrade", days: 7 }])).toEqual(["ben", "cai"]);
    expect(await preview([{ type: "event", op: "did", name: "open", days: 7, where: { key: "plan", value: "free" } }])).toEqual([
      "ana",
      "ben",
    ]);
    expect(
      await preview([{ type: "event", op: "did", name: "upgrade", days: 7, where: { key: "plan", value: "free" } }]),
    ).toEqual([]);
    // Dan upgraded 60 days ago: inside a 90-day population but outside a 7-day event window.
    expect(await preview([{ type: "event", op: "did", name: "upgrade", days: 90 }], { activeDays: 90 })).toEqual(["ana", "dan"]);
    expect(await preview([{ type: "revenue", op: "paid", days: 30 }])).toEqual(["ana"]);
    expect(await preview([{ type: "revenue", op: "not_paid", days: 30 }])).toEqual(["ben", "cai"]);
  });

  it("combines conditions with all or any", async () => {
    const conditions = [
      { type: "platform", op: "eq", value: "android" },
      { type: "trait", key: "plan", op: "eq", value: "pro" },
    ];
    expect(await preview(conditions)).toEqual([]);
    expect(await preview(conditions, { match: "any" })).toEqual(["ana", "ben"]);
  });

  it("follows anonymous users and stays inside one app", async () => {
    await ingest(created.publicKey, [
      { kind: "session_start", anonymousId: "anon-1", sessionId: "s-anon", ctx: { platform: "ios" } },
    ]);
    expect(await preview([{ type: "platform", op: "eq", value: "ios" }])).toEqual(["ana", "anon:anon-1"]);
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    await ingest(other.publicKey, user("zed", { platform: "ios", traits: { plan: "pro" } }));
    expect(await preview([{ type: "trait", key: "plan", op: "eq", value: "pro" }], {}, other.id)).toEqual(["zed"]);
    expect(await preview([{ type: "trait", key: "plan", op: "eq", value: "pro" }])).toEqual(["ana"]);
  });

  it("reports size and population and pages members by recent activity", async () => {
    for (let i = 0; i < 5; i++) await ingest(created.publicKey, user(`p${i}`, { daysAgo: i + 1, traits: { plan: "pro" } }));
    const cohort = (
      await api(`/api/apps/${created.id}/cohorts`, {
        method: "POST",
        body: { name: "Pro", definition: definition([{ type: "trait", key: "plan", op: "eq", value: "pro" }]) },
      })
    ).body;
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { status: number; body: any } = await api(
        `/api/apps/${created.id}/cohorts/${cohort.id}/members?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      expect(page.status).toBe(200);
      expect(page.body.size).toBe(6);
      expect(page.body.population).toBe(8);
      expect(page.body.members.length).toBeLessThanOrEqual(2);
      seen.push(...page.body.members.map((m: { userKey: string }) => m.userKey));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(["ana", "p0", "p1", "p2", "p3", "p4"]);
    expect((await api(`/api/apps/${created.id}/cohorts/${cohort.id}/members?limit=1000`)).body.members.length).toBe(6);
    expect((await api(`/api/apps/${created.id}/cohorts/${cohort.id}/members?cursor=nope`)).status).toBe(400);
  });
});

describe("definitions", () => {
  it("rejects invalid or unbounded definitions", async () => {
    const bad = async (d: unknown) =>
      (await api(`/api/apps/${created.id}/cohorts/preview`, { method: "POST", body: { definition: d } })).body;
    expect((await bad(definition([]))).error).toBe("Invalid cohort");
    expect((await bad(definition([{ type: "trait", key: "plan", op: "eq" }]))).detail).toBe(
      "definition.conditions.0.value: value is required",
    );
    expect((await bad(definition([{ type: "trait", key: "age", op: "gt", value: "20" }]))).detail).toContain("must be a number");
    expect((await bad(definition([{ type: "trait", key: 'a"b', op: "exists" }]))).error).toBe("Invalid cohort");
    expect((await bad(definition([{ type: "event", op: "did", name: "x", days: 3650 }]))).error).toBe("Invalid cohort");
    expect((await bad(definition([{ type: "first_seen", op: "within", days: 1 }], { activeDays: 0 }))).error).toBe(
      "Invalid cohort",
    );
    const many = Array.from({ length: MAX_CONDITIONS + 1 }, () => ({ type: "platform", op: "eq", value: "ios" }));
    expect((await bad(definition(many))).error).toBe("Invalid cohort");
  });

  it("binds every value as a parameter", () => {
    const d = definitionSchema.parse(
      definition([
        { type: "trait", key: "plan", op: "eq", value: "x' OR 1=1 --" },
        { type: "event", op: "did", name: "'; DROP TABLE events; --", days: 7 },
      ]),
    );
    const { sql, params } = compile("app", d, 0);
    expect(sql).not.toContain("DROP");
    expect(sql).not.toContain("OR 1=1");
    expect(params).toContain("x' OR 1=1 --");
  });
});

describe("saved cohorts API", () => {
  const body = {
    name: "Pro users",
    description: "Paying plan",
    definition: definition([{ type: "trait", key: "plan", op: "eq", value: "pro" }]),
  };

  it("creates, reads, updates and deletes cohorts and audits each change without trait values", async () => {
    const res = await api(`/api/apps/${created.id}/cohorts`, { method: "POST", body });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Pro users", description: "Paying plan", createdBy: "owner" });
    const id = res.body.id;
    expect((await api(`/api/apps/${created.id}/cohorts`)).body.map((c: { id: string }) => c.id)).toEqual([id]);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}`)).body.definition.conditions[0].value).toBe("pro");
    expect(
      (await api(`/api/apps/${created.id}/cohorts/${id}/members`)).body.members.map((m: { userKey: string }) => m.userKey),
    ).toEqual(["ana"]);

    const updated = await api(`/api/apps/${created.id}/cohorts/${id}`, {
      method: "PUT",
      body: { ...body, name: "Free users", definition: definition([{ type: "trait", key: "plan", op: "eq", value: "free" }]) },
    });
    expect(updated.status).toBe(200);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}/members`)).body.size).toBe(2);

    expect((await api(`/api/apps/${created.id}/cohorts/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}`)).status).toBe(404);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}`, { method: "DELETE" })).status).toBe(404);

    const entries = (await api("/api/audit?limit=200")).body.entries as { action: string; target: string; details: unknown }[];
    const actions = entries.filter((e) => e.action.startsWith("cohort.")).map((e) => e.action);
    expect(actions.sort()).toEqual(["cohort.create", "cohort.delete", "cohort.update"]);
    expect(JSON.stringify(entries)).not.toContain('"pro"');
    expect(entries.find((e) => e.action === "cohort.create")?.details).toMatchObject({ conditions: ["trait"], match: "all" });
  });

  it("refuses duplicate names and unknown cohorts", async () => {
    expect((await api(`/api/apps/${created.id}/cohorts`, { method: "POST", body })).status).toBe(201);
    const dup = await api(`/api/apps/${created.id}/cohorts`, { method: "POST", body: { ...body, name: "PRO USERS" } });
    expect(dup.status).toBe(409);
    expect((await api(`/api/apps/${created.id}/cohorts/missing`, { method: "PUT", body })).status).toBe(404);
    expect((await api(`/api/apps/${created.id}/cohorts/missing/members`)).status).toBe(404);
  });

  it("keeps cohorts inside their app and removes them with it", async () => {
    const id = (await api(`/api/apps/${created.id}/cohorts`, { method: "POST", body })).body.id;
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    expect((await api(`/api/apps/${other.id}/cohorts/${id}`)).status).toBe(404);
    expect((await api(`/api/apps/${other.id}/cohorts/${id}`, { method: "DELETE" })).status).toBe(404);
    expect((await api(`/api/apps/${other.id}/cohorts`)).body).toEqual([]);
    expect((await api(`/api/apps/${created.id}`, { method: "DELETE" })).status).toBe(204);
    expect(db.prepare("SELECT COUNT(*) n FROM cohorts").get()).toEqual({ n: 0 });
  });

  it("lets read tokens view and preview but not change cohorts, and hides other apps", async () => {
    const id = (await api(`/api/apps/${created.id}/cohorts`, { method: "POST", body })).body.id;
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    const token = async (scopes: string[], appIds: string[] | null = null) =>
      (await api("/api/access/tokens", { method: "POST", body: { name: shortId(), scopes, appIds } })).body.secret as string;
    const reader = await token(["read"], [created.id]);
    expect((await api(`/api/apps/${created.id}/cohorts`, { bearer: reader })).status).toBe(200);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}/members`, { bearer: reader })).status).toBe(200);
    expect(
      (
        await api(`/api/apps/${created.id}/cohorts/preview`, {
          method: "POST",
          bearer: reader,
          body: { definition: body.definition },
        })
      ).status,
    ).toBe(200);
    expect((await api(`/api/apps/${created.id}/cohorts`, { method: "POST", bearer: reader, body })).status).toBe(403);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}`, { method: "PUT", bearer: reader, body })).status).toBe(403);
    expect((await api(`/api/apps/${created.id}/cohorts/${id}`, { method: "DELETE", bearer: reader })).status).toBe(403);
    expect((await api(`/api/apps/${other.id}/cohorts`, { bearer: reader })).status).toBe(404);

    const writer = await token(["read", "write"], [created.id]);
    const made = await api(`/api/apps/${created.id}/cohorts`, {
      method: "POST",
      bearer: writer,
      body: { ...body, name: "By token" },
    });
    expect(made.status).toBe(201);
    expect(made.body.createdBy).toMatch(/.+/);
  });
});
