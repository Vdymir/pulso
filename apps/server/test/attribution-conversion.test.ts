import { beforeEach, describe, expect, it } from "bun:test";
import { nowMillis, shortId } from "../src/util.ts";
import { ADMIN, api, app, conversion, created, DAY, db, ingest, open, reset, visit } from "./helpers/attribution.ts";

beforeEach(reset);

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

  // Good test: adding conversion once leaked windowDays into the existing attribution response.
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
