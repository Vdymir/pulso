import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { campaignValue, sanitizeCampaign } from "../src/attribution.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const DAY = 86_400_000;
let app: ReturnType<typeof createApp>;
let db: DB;
let created: { id: string; publicKey: string };

const api = async (path: string, bearer = ADMIN) => {
  const res = await app.request(path, { headers: { authorization: `Bearer ${bearer}` } });
  return { status: res.status, body: (await res.json()) as any };
};
const report = (query: string) => api(`/api/apps/${created.id}/attribution?${query}`);
const conversion = (query: string, appId = created.id) => api(`/api/apps/${appId}/attribution/conversion?${query}`);
const ingest = async (events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: shortId(), ts: nowMillis(), ...e })) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { accepted: number; rejected: number };
};
const open = (session: string, anonymousId: string, props: Record<string, unknown>, ts = nowMillis()) => ({
  kind: "track",
  name: "campaign_open",
  sessionId: session,
  anonymousId,
  ts,
  props,
});
const visit = (session: string, anonymousId: string, ts = nowMillis(), name = "home") => ({
  kind: "screen",
  name,
  sessionId: session,
  anonymousId,
  ts,
});

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Attribution" }),
  });
  created = (await res.json()) as typeof created;
});

describe("campaign values", () => {
  it("keeps allowed fields only and rejects URLs, queries and emails", () => {
    expect(campaignValue("  newsletter ")).toBe("newsletter");
    expect(campaignValue("x".repeat(150))).toHaveLength(100);
    for (const bad of ["https://ads.example.invalid/c?id=1", "a=b", "a&b", "who@example.invalid", "?x", "", "  ", 4])
      expect(campaignValue(bad)).toBeUndefined();
    expect(sanitizeCampaign({ source: "ads", gclid: "abc", url: "https://x.invalid", content: "banner" })).toEqual({
      source: "ads",
      content: "banner",
    });
    // Term and content alone do not say where a visit came from.
    expect(sanitizeCampaign({ term: "shoes" })).toBeUndefined();
  });
});

describe("ingest", () => {
  it("stores only allowed campaign fields and never a raw URL", async () => {
    await ingest([
      open("s1", "a1", {
        source: "newsletter",
        medium: "email",
        campaign: "launch",
        url: "https://example.invalid/?utm_source=newsletter&token=secret",
        referrer: "https://mail.example.invalid/inbox",
        gclid: "click-id",
        term: "https://evil.invalid",
      }),
    ]);
    const row = db.prepare("SELECT props FROM events WHERE name = 'campaign_open'").get() as { props: string };
    expect(JSON.parse(row.props)).toEqual({ source: "newsletter", medium: "email", campaign: "launch" });
    expect(row.props).not.toContain("://");
  });

  it("leaves other events' props untouched", async () => {
    await ingest([{ kind: "track", name: "share", anonymousId: "a1", props: { url: "/home", source: "menu" } }]);
    const row = db.prepare("SELECT props FROM events WHERE name = 'share'").get() as { props: string };
    expect(JSON.parse(row.props)).toEqual({ url: "/home", source: "menu" });
  });
});

describe("GET /api/apps/:appId/attribution", () => {
  it("attributes each user to the campaign of their first session", async () => {
    const t = nowMillis() - 3 * DAY;
    await ingest([
      // u1: first session from the newsletter, later one from ads.
      open("s1", "a1", { source: "newsletter", medium: "email" }, t),
      visit("s1", "a1", t),
      open("s2", "a1", { source: "ads", medium: "cpc" }, t + DAY),
      // u2: first session organic, later through ads; stays unattributed.
      visit("s3", "a2", t),
      open("s4", "a2", { source: "ads" }, t + DAY),
      // u3: campaign without a source is kept as an unknown source.
      open("s5", "a3", { medium: "social", campaign: "spring" }, t),
      // u4: a source Pulso has never seen is reported as sent.
      open("s6", "a4", { source: "Partner-Forum" }, t),
      { kind: "track", name: "purchase", anonymousId: "a1", sessionId: "s2", ts: t + DAY },
      { kind: "track", name: "purchase", anonymousId: "a3", sessionId: "s5", ts: t },
    ]);
    const res = await report("model=first_user&by=source&goal=purchase");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ model: "first_user", by: "source", goal: "purchase", total: 4, attributed: 3 });
    expect(res.body.rows).toEqual(
      expect.arrayContaining([
        { value: "newsletter", count: 1, converted: 1, rate: 1 },
        { value: null, count: 1, converted: 1, rate: 1 },
        { value: "Partner-Forum", count: 1, converted: 0, rate: 0 },
      ]),
    );
    expect(res.body.rows).toHaveLength(3);
    expect(res.body.unattributed).toEqual({ count: 1, converted: 0, rate: 0 });
  });

  it("attributes sessions to their first campaign and counts goals within the session", async () => {
    const t = nowMillis() - DAY;
    await ingest([
      open("s1", "a1", { source: "ads", campaign: "black-friday" }, t),
      open("s1", "a1", { source: "newsletter" }, t + 1000),
      { kind: "track", name: "purchase", anonymousId: "a1", sessionId: "s1", ts: t + 2000 },
      open("s2", "a1", { source: "ads", campaign: "black-friday" }, t + DAY / 2),
      visit("s3", "a2", t),
      { kind: "track", name: "purchase", anonymousId: "a2", sessionId: "s4", ts: t + 10 },
    ]);
    const bySource = (await report("model=session&by=source&goal=purchase")).body;
    expect(bySource.total).toBe(4);
    expect(bySource.rows).toEqual([{ value: "ads", count: 2, converted: 1, rate: 0.5 }]);
    expect(bySource.unattributed).toEqual({ count: 2, converted: 1, rate: 0.5 });
    const byCampaign = (await report("model=session&by=campaign")).body;
    expect(byCampaign.rows).toEqual([{ value: "black-friday", count: 2, converted: null, rate: null }]);
    expect(byCampaign.unattributed).toEqual({ count: 2, converted: null, rate: null });
  });

  it("counts a goal only from the campaign on and within the conversion window", async () => {
    const t = nowMillis() - 5 * DAY;
    await ingest([
      // s1: the purchase happens before the campaign opens the session, so the campaign does not get it.
      visit("s1", "a1", t),
      { kind: "track", name: "purchase", anonymousId: "a1", sessionId: "s1", ts: t + 1000 },
      open("s1", "a1", { source: "ads" }, t + 2000),
      // s2: the purchase follows the campaign in the same session.
      open("s2", "a2", { source: "ads" }, t),
      { kind: "track", name: "purchase", anonymousId: "a2", sessionId: "s2", ts: t + 1000 },
      // s3: the purchase comes two days later, in another session.
      open("s3", "a3", { source: "newsletter" }, t),
      { kind: "track", name: "purchase", anonymousId: "a3", sessionId: "s4", ts: t + 2 * DAY },
    ]);
    const rows = async (query: string) =>
      Object.fromEntries(
        ((await report(`by=source&goal=purchase&${query}`)).body.rows as any[]).map((r) => [r.value, r.converted]),
      );
    // First users: 30 days from the campaign by default, or the window asked for.
    expect(await rows("model=first_user")).toEqual({ ads: 1, newsletter: 1 });
    expect(await rows("model=first_user&windowDays=1")).toEqual({ ads: 1, newsletter: 0 });
    // Sessions: the same session by default, or a window across the user's later sessions.
    expect(await rows("model=session")).toEqual({ ads: 1, newsletter: 0 });
    expect(await rows("model=session&windowDays=7")).toEqual({ ads: 1, newsletter: 1 });
  });

  it("reads values stored before ingest cleaned them like ingest would", async () => {
    const t = nowMillis() - DAY;
    await ingest([visit("s1", "l1", t), visit("s2", "l2", t), visit("s3", "l3", t), visit("s4", "l4", t)]);
    const legacy = (session: string, user: string, ts: number, props: Record<string, unknown>) =>
      db
        .prepare(
          "INSERT INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, props) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .run(shortId(), created.id, "track", "campaign_open", ts, ts, session, `anon:${user}`, JSON.stringify(props));
    legacy("s1", "l1", t, { source: true, medium: "email" }); // a boolean is no source
    legacy("s2", "l2", t, { source: { id: 1 }, campaign: "spring" }); // nor is an object
    legacy("s3", "l3", t, { source: "", medium: "  " }); // nothing ingest would keep: not a campaign
    legacy("s4", "l4", t, { source: "" });
    legacy("s4", "l4", t + 1000, { source: " ads " }); // the first open with a value counts, trimmed
    for (const model of ["first_user", "session"]) {
      const body = (await report(`model=${model}&by=source`)).body;
      expect(body.rows).toEqual([
        { value: null, count: 2, converted: null, rate: null },
        { value: "ads", count: 1, converted: null, rate: null },
      ]);
      expect(body.unattributed.count).toBe(1);
      const rows = (await conversion(`model=${model}`)).body.rows;
      expect(rows.map((r: any) => [r.source, r.medium, r.campaign])).toEqual(
        expect.arrayContaining([
          [null, "email", null],
          [null, null, "spring"],
          ["ads", null, null],
        ]),
      );
      expect(rows).toHaveLength(3);
    }
  });

  it("follows identity merges, erasure and retention", async () => {
    // Ingest clamps timestamps to at most 30 days old, so keep both ages well inside that window. A 30-day
    // retention would put the clamped event exactly on the cutoff and make the test depend on the clock.
    const old = nowMillis() - 20 * DAY;
    await ingest([
      open("s1", "a1", { source: "ads" }),
      { kind: "identify", userId: "u1", anonymousId: "a1" },
      open("s2", "a2", { source: "ads" }, old),
    ]);
    expect((await report("model=first_user&days=90")).body.rows).toEqual([
      { value: "ads", count: 2, converted: null, rate: null },
    ]);

    const erase = await app.request(`/api/apps/${created.id}/users/u1`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({ confirm: "u1" }),
    });
    expect(erase.status).toBe(204);
    expect(db.prepare("SELECT COUNT(*) n FROM events WHERE session_id = 's1'").get()).toEqual({ n: 0 });
    expect((await report("model=first_user&days=90")).body.rows).toEqual([
      { value: "ads", count: 1, converted: null, rate: null },
    ]);

    const put = await app.request(`/api/apps/${created.id}/privacy`, {
      method: "PUT",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({
        scrub: true,
        scrubKeys: [],
        retention: { analyticsDays: 10, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
      }),
    });
    expect(put.status).toBe(200);
    expect((await report("model=first_user&days=90")).body).toMatchObject({ total: 0, rows: [] });
  });

  it("validates parameters and respects token scopes", async () => {
    expect((await report("model=last_click")).status).toBe(400);
    expect((await report("by=url")).status).toBe(400);
    expect((await report(`goal=${"x".repeat(121)}`)).status).toBe(400);
    expect((await report("windowDays=0")).status).toBe(400);
    expect((await report("windowDays=1.5")).status).toBe(400);
    expect((await report("windowDays=")).status).toBe(200);

    const token = async (scopes: string[], appIds: string[] | null) => {
      const res = await app.request("/api/access/tokens", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "t", scopes, appIds }),
      });
      return ((await res.json()) as { secret: string }).secret;
    };
    const reader = await token(["read"], [created.id]);
    expect((await api(`/api/apps/${created.id}/attribution`, reader)).status).toBe(200);

    const other = (await (
      await app.request("/api/apps", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "Other" }),
      })
    ).json()) as { id: string };
    const outsider = await token(["read"], [other.id]);
    expect((await api(`/api/apps/${created.id}/attribution`, outsider)).status).toBeGreaterThanOrEqual(403);
    expect((await api(`/api/apps/${created.id}/attribution`, "not-a-token")).status).toBe(401);
  });
});

describe("GET /api/apps/:appId/attribution/conversion", () => {
  const purchase = (session: string, anonymousId: string, ts: number) => ({
    kind: "track",
    name: "purchase",
    sessionId: session,
    anonymousId,
    ts,
  });
  const pay = (userKey: string, price: number, ts: number, environment = "PRODUCTION", appId = created.id) =>
    db
      .prepare(
        "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, ts, environment, raw, received_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(shortId(), appId, price < 0 ? "CANCELLATION" : "INITIAL_PURCHASE", userKey, price, ts, environment, "{}", ts);
  const row = (body: any, source: string) => body.rows.find((r: any) => r.source === source);
  const newsletter = { source: "newsletter", medium: "email", campaign: "spring" };

  // a1: newsletter first session, buys two days later in another session (refund and repurchase, sandbox ignored).
  // a2: organic, converts in its first session. a3: newsletter, but its purchase and revenue come before the campaign.
  // a4: ads, never converts. a5: organic first session, ads later. a6: two promo sessions, one purchase.
  const scenario = async (t: number) => {
    await ingest([
      open("s1", "a1", newsletter, t),
      purchase("s1b", "a1", t + 2 * DAY),
      visit("s2", "a2", t),
      purchase("s2", "a2", t + 3_600_000),
      visit("s3", "a3", t),
      purchase("s3", "a3", t + 1000),
      open("s3", "a3", newsletter, t + 2000),
      open("s4", "a4", { source: "ads", medium: "cpc", campaign: "brand" }, t),
      visit("s5", "a5", t),
      open("s6", "a5", { source: "ads", medium: "cpc", campaign: "brand" }, t + DAY),
      purchase("s6", "a5", t + DAY + 1),
      open("s7", "a6", { source: "promo" }, t),
      open("s8", "a6", { source: "promo" }, t + 3_600_000),
      purchase("s8", "a6", t + 2 * 3_600_000),
    ]);
    pay("anon:a1", 10, t + 2 * DAY);
    pay("anon:a1", 100, t + 2 * DAY, "SANDBOX");
    pay("anon:a1", -10, t + 3 * DAY);
    pay("anon:a1", 6, t + 4 * DAY);
    pay("anon:a3", 50, t + 1000);
    pay("anon:a6", 20, t + 2 * 3_600_000);
  };

  it("reports first-user conversion and net production revenue per campaign", async () => {
    await scenario(nowMillis() - 10 * DAY);
    const res = await conversion("model=first_user&goal=purchase");
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body).toMatchObject({
      model: "first_user",
      goal: "purchase",
      windowDays: 30,
      minUsers: 30,
      revenueTracked: true,
      total: 6,
      attributed: 4,
      converted: 4,
    });
    expect(body.conversion.rate).toBeCloseTo(4 / 6, 4);
    expect(body.rows.map((r: any) => [r.source, r.medium, r.campaign, r.users])).toEqual([
      ["newsletter", "email", "spring", 2],
      ["ads", "cpc", "brand", 1],
      ["promo", null, null, 1],
    ]);
    // a3's purchase and revenue happened before its campaign, so only a1 converts and pays for the newsletter.
    expect(row(body, "newsletter")).toEqual({
      ...newsletter,
      users: 2,
      sessions: null,
      converters: 1,
      conversion: { rate: 0.5, low: expect.any(Number), high: expect.any(Number) },
      convertedSessions: null,
      sessionConversion: null,
      revenue: 6,
      payingUsers: 1,
      revenuePerUser: 3,
      smallSample: true,
    });
    expect(row(body, "newsletter").conversion.low).toBeLessThan(0.5);
    expect(row(body, "newsletter").conversion.high).toBeGreaterThan(0.5);
    expect(row(body, "ads")).toMatchObject({ users: 1, converters: 0, conversion: { rate: 0 }, revenue: 0, payingUsers: 0 });
    expect(row(body, "promo")).toMatchObject({ users: 1, converters: 1, revenue: 20, payingUsers: 1 });
    // a5 arrived through ads only in a later session, so it stays unattributed with a2.
    expect(body.unattributed).toMatchObject({ users: 2, converters: 2, conversion: { rate: 1 }, revenue: 0, smallSample: true });
    expect(body.otherRows).toBe(0);
  });

  it("reports session conversion within the session, or within a window", async () => {
    await scenario(nowMillis() - 10 * DAY);
    const same = (await conversion("model=session&goal=purchase")).body;
    expect(same).toMatchObject({ model: "session", windowDays: null, total: 9, attributed: 6, converted: 4 });
    expect(same.rows.map((r: any) => r.source)).toEqual(["ads", "newsletter", "promo"]);
    expect(row(same, "ads")).toMatchObject({
      users: 2,
      sessions: 2,
      converters: 1,
      convertedSessions: 1,
      sessionConversion: { rate: 0.5 },
      conversion: { rate: 0.5 },
    });
    expect(row(same, "newsletter")).toMatchObject({ sessions: 2, convertedSessions: 0, revenue: 0 });
    expect(row(same, "promo")).toMatchObject({ users: 1, sessions: 2, converters: 1, convertedSessions: 1, revenue: 20 });
    // s1b (purchase and revenue in the same session), s2 (converts) and s5.
    expect(same.unattributed).toMatchObject({ users: 3, sessions: 3, convertedSessions: 2, converters: 2, revenue: 10 });

    const week = (await conversion("model=session&goal=purchase&windowDays=7")).body;
    expect(week.windowDays).toBe(7);
    expect(row(week, "newsletter")).toMatchObject({ convertedSessions: 1, converters: 1, revenue: 6, payingUsers: 1 });
    // Both promo sessions reach the purchase, but the user and the revenue count once in the row.
    expect(row(week, "promo")).toMatchObject({ users: 1, sessions: 2, convertedSessions: 2, converters: 1, revenue: 20 });
  });

  it("counts conversions and revenue up to the end of the window, never before the campaign", async () => {
    const t = nowMillis() - 5 * DAY;
    await ingest([
      open("s1", "b1", { source: "ads" }, t),
      purchase("s1x", "b1", t + DAY),
      open("s2", "b2", { source: "ads" }, t),
      purchase("s2x", "b2", t + DAY + 1),
      visit("s3", "b3", t - 1),
      purchase("s3", "b3", t - 1),
      open("s3", "b3", { source: "ads" }, t),
    ]);
    pay("anon:b1", 5, t + DAY);
    pay("anon:b2", 7, t + DAY + 1);
    pay("anon:b3", 9, t - 1);
    const body = (await conversion("model=first_user&goal=purchase&windowDays=1")).body;
    expect(body.rows).toHaveLength(1);
    expect(row(body, "ads")).toMatchObject({ users: 3, converters: 1, revenue: 5, payingUsers: 1 });
    const wider = (await conversion("model=first_user&goal=purchase&windowDays=2")).body;
    expect(row(wider, "ads")).toMatchObject({ users: 3, converters: 2, revenue: 12, payingUsers: 2 });
  });

  it("tells missing data from zero and flags small samples", async () => {
    const t = nowMillis() - DAY;
    await ingest(Array.from({ length: 30 }, (_, i) => open(`s${i}`, `c${i}`, { source: "big" }, t)));
    await ingest([open("x1", "d1", { source: "tiny" }, t)]);
    const body = (await conversion("")).body;
    expect(body).toMatchObject({ model: "first_user", goal: null, revenueTracked: false, converted: null, conversion: null });
    expect(row(body, "big")).toMatchObject({
      users: 30,
      converters: null,
      conversion: null,
      revenue: null,
      payingUsers: null,
      revenuePerUser: null,
      smallSample: false,
    });
    expect(row(body, "tiny").smallSample).toBe(true);
    // An empty unattributed row has no rate rather than a rate of zero.
    expect((await conversion("goal=purchase")).body.unattributed).toMatchObject({ users: 0, converters: 0, conversion: null });
  });

  it("never shows a URL stored before ingest cleaned campaign values", async () => {
    const t = nowMillis() - DAY;
    await ingest([visit("s1", "e1", t)]);
    db.prepare(
      "INSERT INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, props) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(
      shortId(),
      created.id,
      "track",
      "campaign_open",
      t,
      t,
      "s1",
      "anon:e1",
      JSON.stringify({ source: "https://x.invalid/?t=1", medium: 7 }),
    );
    const body = (await conversion("")).body;
    expect(body.rows).toEqual([expect.objectContaining({ source: null, medium: "7", campaign: null, users: 1 })]);
    expect(JSON.stringify(body)).not.toContain("://");
  });

  it("keeps apps apart", async () => {
    const t = nowMillis() - DAY;
    await scenario(t);
    const other = (await (
      await app.request("/api/apps", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "Other" }),
      })
    ).json()) as { id: string; publicKey: string };
    const res = await app.request(`/v1/ingest?key=${other.publicKey}`, {
      method: "POST",
      body: JSON.stringify({
        events: [open("s1", "a1", { source: "elsewhere" }, t), purchase("s1", "a1", t + 1)].map((e) => ({ id: shortId(), ...e })),
      }),
    });
    expect(res.status).toBe(200);
    pay("anon:a1", 1000, t + 2, "PRODUCTION", other.id);

    const mine = (await conversion("goal=purchase")).body;
    expect(mine.rows.map((r: any) => r.source)).toEqual(["newsletter", "ads", "promo"]);
    expect(row(mine, "newsletter").revenue).toBe(6);
    const theirs = (await conversion("goal=purchase", other.id)).body;
    expect(theirs).toMatchObject({ total: 1, attributed: 1, converted: 1 });
    expect(theirs.rows).toEqual([expect.objectContaining({ source: "elsewhere", users: 1, converters: 1, revenue: 1000 })]);
  });

  it("leaves the attribution report as it was", async () => {
    await scenario(nowMillis() - 10 * DAY);
    const report = (await api(`/api/apps/${created.id}/attribution?model=first_user&by=source&goal=purchase`)).body;
    expect(Object.keys(report).sort()).toEqual([
      "attributed",
      "by",
      "goal",
      "model",
      "otherRows",
      "rows",
      "total",
      "unattributed",
    ]);
    expect(Object.keys(report.rows[0]).sort()).toEqual(["converted", "count", "rate", "value"]);
    const totals = (await conversion("model=first_user&goal=purchase&windowDays=365")).body;
    expect(report).toMatchObject({ total: totals.total, attributed: totals.attributed });
  });

  it("validates parameters and respects token scopes", async () => {
    for (const query of [
      "model=last_click",
      "windowDays=0",
      "windowDays=1.5",
      "windowDays=366",
      "windowDays=week",
      `goal=${"x".repeat(121)}`,
    ]) {
      const res = await conversion(query);
      expect(res.status).toBe(400);
      expect(typeof res.body.error).toBe("string");
    }
    expect((await conversion("model=&goal=&windowDays=")).body).toMatchObject({
      model: "first_user",
      goal: null,
      windowDays: 30,
    });
    expect((await conversion("model=session&goal=%20purchase%20")).body).toMatchObject({ goal: "purchase", windowDays: null });

    const token = async (appIds: string[]) => {
      const res = await app.request("/api/access/tokens", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "t", scopes: ["read"], appIds }),
      });
      return ((await res.json()) as { secret: string }).secret;
    };
    expect((await api(`/api/apps/${created.id}/attribution/conversion`, await token([created.id]))).status).toBe(200);
    const other = (await (
      await app.request("/api/apps", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ name: "Other" }),
      })
    ).json()) as { id: string };
    expect((await api(`/api/apps/${created.id}/attribution/conversion`, await token([other.id]))).status).toBeGreaterThanOrEqual(
      403,
    );
    expect((await api(`/api/apps/${created.id}/attribution/conversion`, "not-a-token")).status).toBe(401);
  });
});
