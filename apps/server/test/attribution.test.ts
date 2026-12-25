import { beforeEach, describe, expect, it } from "bun:test";
import { campaignValue, sanitizeCampaign } from "../src/attribution.ts";
import { nowMillis, shortId } from "../src/util.ts";
import { ADMIN, api, app, conversion, created, DAY, db, ingest, open, report, reset, visit } from "./helpers/attribution.ts";

beforeEach(reset);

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
