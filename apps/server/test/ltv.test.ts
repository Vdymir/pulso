import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { DAY_MARKS } from "../src/ltv.ts";
import { DAY } from "../src/util.ts";

const ADMIN = "adm_test";
const HOUR = 3_600_000;
// Sunday 2026-12-20 at noon UTC. Weeks start on Monday.
const NOW = Date.UTC(2026, 11, 20, 12);
const at = (iso: string) => Date.parse(iso);

let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let shop: string;
let other: string;
let free: string;

const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON responses
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

let seq = 0;
const session = (appId: string, user: string, startedAt: number, platform: string | null) =>
  db
    .prepare("INSERT INTO sessions (app_id, id, user_key, platform, started_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)")
    .run(appId, `s${++seq}`, user, platform, startedAt, startedAt + HOUR);
const revenue = (appId: string, user: string, ts: number, price: number, environment = "PRODUCTION") =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, environment, ts, raw, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?)",
    )
    .run(`r${++seq}`, appId, price < 0 ? "CANCELLATION" : "INITIAL_PURCHASE", user, price, environment, ts, ts);

const ltv = async (query = "", appId = shop) => {
  const res = await api(`/api/apps/${appId}/revenue/ltv${query}`);
  expect(res.status).toBe(200);
  return res.body;
};
type Mark = { day: number; users: number; complete: boolean; netRevenue: number | null; revenuePerUser: number | null };
type Group = { key: string; users: number; payingUsers: number; netRevenue: number | null; marks: Mark[] };
const group = (body: { groups: Group[] }, key: string) => body.groups.find((g) => g.key === key) as Group;
const mark = (g: Group, day: number) => g.marks.find((m) => m.day === day) as Mark;

afterEach(() => {
  setSystemTime();
});

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid", now: () => NOW });
  shop = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
  other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body.id;
  free = (await api("/api/apps", { method: "POST", body: { name: "Free" } })).body.id;

  // Week of Monday 2026-10-05. Ana pays 10 on day 0 and 10 on day 31, then gets 10 refunded on day 40.
  // Her later Android session does not change her first platform. Ben never pays.
  const ana = at("2026-10-05T10:00:00Z");
  session(shop, "ana", ana, "ios");
  session(shop, "ana", ana + 20 * DAY, "android");
  revenue(shop, "ana", ana + 12 * HOUR, 10);
  revenue(shop, "ana", ana + 31 * DAY, 10);
  revenue(shop, "ana", ana + 40 * DAY, -10);
  revenue(shop, "ana", ana + DAY, 100, "SANDBOX");
  session(shop, "ben", at("2026-10-07T10:00:00Z"), "android");

  // Week of 2026-11-02. Cai pays 20 on day 3. Dia paid 50 two days before her first session (left out) and 1 two
  // hours before it (clock skew: counted at D0).
  const cai = at("2026-11-02T12:00:00Z");
  session(shop, "cai", cai, "android");
  revenue(shop, "cai", cai + 3 * DAY, 20);
  const dia = at("2026-11-04T12:00:00Z");
  session(shop, "dia", dia, "web");
  revenue(shop, "dia", dia - 2 * DAY, 50);
  revenue(shop, "dia", dia - 2 * HOUR, 1);

  // Week of 2026-12-14. Eli is six days old; Fay arrived 16 hours ago and has not completed day 0.
  const eli = at("2026-12-14T08:00:00Z");
  session(shop, "eli", eli, "ios");
  revenue(shop, "eli", eli + 2 * HOUR, 5);
  session(shop, "fay", at("2026-12-19T20:00:00Z"), "web");

  // Another app with the same user key and its own revenue.
  session(other, "ana", ana, "ios");
  revenue(other, "ana", ana + HOUR, 999);
  // An app with users but no RevenueCat events at all.
  session(free, "gus", ana, "ios");
});

describe("revenue and LTV by cohort", () => {
  it("groups users by the week of their first session and computes cumulative revenue per user", async () => {
    const body = await ltv();
    expect(body.group).toBe("week");
    expect(body.marks).toEqual([...DAY_MARKS]);
    expect(body.from).toBe("2026-06-22"); // 180 days back from 2026-12-20, moved to Monday
    expect(body.to).toBe("2026-12-20");
    expect(body.cohort).toBeNull();
    expect(body.groups.map((g: Group) => g.key)).toEqual(["2026-10-05", "2026-11-02", "2026-12-14"]);

    const october = group(body, "2026-10-05");
    // Ben never paid but stays in the denominator; the sandbox purchase is excluded.
    expect(october).toMatchObject({ users: 2, payingUsers: 1, payingConversion: 0.5, netRevenue: 10, arpu: 5, arppu: 10 });
    expect(mark(october, 0)).toMatchObject({ users: 2, complete: true, netRevenue: 10, revenuePerUser: 5, payingUsers: 1 });
    expect(mark(october, 30).revenuePerUser).toBe(5);
    // Day 31 purchase and day 40 refund net out by D60.
    expect(mark(october, 60)).toMatchObject({ users: 2, complete: true, netRevenue: 10, revenuePerUser: 5 });
    // Neither user is 91 days old yet: never extrapolated.
    expect(mark(october, 90)).toMatchObject({ users: 0, complete: false, netRevenue: 0, revenuePerUser: null });
  });

  it("nets refunds at the day they happen", async () => {
    const body = await ltv("?group=month&from=2026-10-01&to=2026-10-31");
    const october = group(body, "2026-10");
    expect(mark(october, 30).netRevenue).toBe(10);
    expect(october.netRevenue).toBe(10);
    // A purchase on day 45 lands in D60, next to the day-40 refund.
    revenue(shop, "ben", at("2026-10-07T10:00:00Z") + 45 * DAY, 7);
    expect(mark(group(await ltv("?group=month&from=2026-10-01&to=2026-10-31"), "2026-10"), 60).netRevenue).toBe(17);
  });

  it("counts clock-skewed revenue at D0 and leaves out revenue from before the first session", async () => {
    const body = await ltv();
    const november = group(body, "2026-11-02");
    expect(november).toMatchObject({ users: 2, payingUsers: 2, netRevenue: 21 });
    expect(mark(november, 0)).toMatchObject({ users: 2, netRevenue: 1, revenuePerUser: 0.5 });
    expect(mark(november, 7)).toMatchObject({ users: 2, netRevenue: 21, revenuePerUser: 10.5 });
    expect(mark(november, 60)).toMatchObject({ users: 0, complete: false, revenuePerUser: null });
    expect(body.revenueData).toMatchObject({ connected: true, excludedBeforeFirstSeen: 1 });
  });

  it("only counts users who reached a mark and flags incomplete cells", async () => {
    const december = group(await ltv(), "2026-12-14");
    expect(december.users).toBe(2);
    // Fay has not completed her first day: D0 describes Eli alone.
    expect(mark(december, 0)).toMatchObject({ users: 1, complete: false, netRevenue: 5, revenuePerUser: 5 });
    expect(mark(december, 1)).toMatchObject({ users: 1, complete: false, revenuePerUser: 5 });
    expect(mark(december, 7)).toMatchObject({ users: 0, complete: false, revenuePerUser: null });
  });

  it("adds every user to the total row", async () => {
    const { total } = await ltv();
    expect(total).toMatchObject({ key: "all", users: 6, payingUsers: 4, netRevenue: 36 });
    expect(mark(total, 0)).toMatchObject({ users: 5, complete: false, netRevenue: 16 });
    expect(mark(total, 7)).toMatchObject({ users: 4, netRevenue: 31, revenuePerUser: 7.75 });
  });

  it("groups by month and by the platform of the first session", async () => {
    const monthly = await ltv("?group=month");
    expect(monthly.from).toBe("2026-06-01");
    expect(monthly.groups.map((g: Group) => [g.key, g.users])).toEqual([
      ["2026-10", 2],
      ["2026-11", 2],
      ["2026-12", 2],
    ]);
    const platforms = await ltv("?group=platform");
    expect(platforms.groups.map((g: Group) => [g.key, g.users, g.netRevenue])).toEqual([
      ["android", 2, 20],
      ["ios", 2, 15],
      ["web", 2, 1],
    ]);
  });

  it("filters by first-seen dates and moves from back to the start of the week", async () => {
    const body = await ltv("?from=2026-11-04&to=2026-11-30");
    expect(body.from).toBe("2026-11-02");
    expect(body.to).toBe("2026-11-30");
    expect(body.groups.map((g: Group) => g.key)).toEqual(["2026-11-02"]);
    expect(body.total.users).toBe(2);
    // A future end date stops at today.
    expect((await ltv("?to=2027-03-01")).to).toBe("2026-12-20");
  });

  it("restricts the users to the members of a saved cohort", async () => {
    const created = await api(`/api/apps/${shop}/cohorts`, {
      method: "POST",
      body: {
        name: "iOS",
        definition: { match: "all", activeDays: 365, conditions: [{ type: "platform", op: "eq", value: "ios" }] },
      },
    });
    expect(created.status).toBe(201);
    const body = await ltv(`?cohort=${created.body.id}&group=platform`);
    expect(body.cohort).toEqual({ id: created.body.id, name: "iOS" });
    expect(body.total).toMatchObject({ users: 2, netRevenue: 15 });
    expect(body.groups.map((g: Group) => g.key)).toEqual(["ios"]);
    // A cohort of another app is not found.
    expect((await api(`/api/apps/${other}/revenue/ltv?cohort=${created.body.id}`)).status).toBe(404);
    expect((await api(`/api/apps/${shop}/revenue/ltv?cohort=missing`)).status).toBe(404);
  });

  it("keeps apps apart", async () => {
    const body = await ltv("", other);
    expect(body.total).toMatchObject({ users: 1, netRevenue: 999 });
    expect((await ltv()).total.netRevenue).toBe(36);
    expect((await api("/api/apps/nope/revenue/ltv")).status).toBe(404);
  });

  it("tells missing revenue data apart from zero revenue", async () => {
    const body = await ltv("", free);
    expect(body.revenueData).toEqual({ connected: false, productionEvents: 0, lastEventAt: null, excludedBeforeFirstSeen: 0 });
    expect(body.total).toMatchObject({ users: 1, payingUsers: 0, netRevenue: null, arpu: null });
    expect(mark(body.total, 0)).toMatchObject({ users: 1, complete: true, netRevenue: null, revenuePerUser: null });
    // Sandbox-only apps are connected, with zero production revenue.
    revenue(free, "gus", at("2026-10-06T10:00:00Z"), 4, "SANDBOX");
    const sandbox = await ltv("", free);
    expect(sandbox.revenueData).toMatchObject({ connected: true, productionEvents: 0, lastEventAt: null });
    expect(mark(sandbox.total, 0)).toMatchObject({ netRevenue: 0, revenuePerUser: 0 });
  });

  it("validates the query", async () => {
    for (const query of ["?group=day", "?from=2026-13-01", "?from=2026-12-01&to=2026-11-01", "?from=2024-01-01"]) {
      const res = await api(`/api/apps/${shop}/revenue/ltv${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid LTV query");
    }
  });

  it("leaves the revenue report unchanged", async () => {
    // This report counts its days from the system clock, not from `now`.
    setSystemTime(NOW);
    const res = await api(`/api/apps/${shop}/revenue?days=90`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ["byCountry", "byPlatform", "byProduct", "byStore", "coverage", "daily", "kpis", "recent"].sort(),
    );
    // 10 + 10 - 10 (Ana) + 20 (Cai) + 51 (Dia) + 5 (Eli), sandbox excluded.
    expect(res.body.kpis.netRevenue).toBe(86);
  });
});
