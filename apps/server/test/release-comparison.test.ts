import { beforeEach, describe, expect, it } from "bun:test";
import { isoDay } from "../src/metrics-base.ts";
import {
  api,
  compare,
  created,
  ctx,
  DAY,
  db,
  during,
  error,
  type Event,
  HOUR,
  ingest,
  now,
  people,
  perf,
  purchase,
  reset,
  session,
  track,
  V1,
  V2,
} from "./helpers/release-comparison.ts";

const [one, two] = [ctx("1.0.0"), ctx("2.0.0")];
/** Both releases from 200 to 30 hours ago, so everyone overlaps and has had a day of follow-up. */
const both = (count: number) => {
  const old = people("old", count);
  const fresh = people("new", count);
  return {
    old,
    fresh,
    events: [
      ...["old-edge", "new-edge"].flatMap((user, i) => [200, 30].map((at) => session(user, at, i ? two : one))),
      ...old.map((user) => session(user, 100, one)),
      ...fresh.map((user) => session(user, 100, two)),
    ] as Event[],
  };
};
beforeEach(reset);

describe("who is compared", () => {
  it("only reads the days in which both releases were seen", async () => {
    await ingest([
      ...[400, 100].map((at) => session("a", at, one)),
      ...[200, 50].map((at) => session("b", at, two)),
      session("before", 300, one),
      session("after", 20, two),
      session("within", 150, one),
    ]);
    const { sides, notes } = await compare();
    expect(sides.baseline).toMatchObject({ users: 2, firstSeen: now - 400 * HOUR, lastSeen: now - 100 * HOUR });
    expect(sides.candidate).toMatchObject({ users: 1, firstSeen: now - 200 * HOUR, lastSeen: now - 20 * HOUR });
    expect(sides.baseline.window).toEqual({ from: now - 200 * HOUR, to: now - 100 * HOUR });
    expect(sides.candidate.window).toEqual(sides.baseline.window);
    expect(notes).toContain("under_a_week");
  });

  it("says when they never coincided, and compares their own days on request", async () => {
    await ingest([
      ...people("a", 3).map((user) => session(user, 24 * 15, one)),
      ...people("b", 2).map((user) => session(user, 24 * 3, two)),
    ]);
    const apart = await compare();
    expect(apart).toMatchObject({ metrics: null, notes: ["no_overlap"], sides: { baseline: { window: null, users: 0 } } });
    const day = (ago: number) => isoDay((now - ago * DAY) / DAY);
    const window = {
      mode: "historical",
      baseline: { from: day(16), to: day(14) },
      candidate: { from: day(4), to: day(2) },
    };
    const own = await compare({ window });
    expect([own.sides.baseline.users, own.sides.candidate.users]).toEqual([3, 2]);
    expect(own.sides.baseline.observedShare).toBe(1);
    expect(own.notes).toContain("historical");
    expect(own.metrics.crashes).toMatchObject({ result: "insufficient" });
  });

  it("puts people who updated on both sides, and only counts what they did on each", async () => {
    await ingest([
      ...[200, 30].flatMap((at) => [session("a", at, one), session("b", at, two)]),
      session("moved", 150, one),
      session("moved", 90, two),
      during("moved", 90, two, error(true)),
    ]);
    const { coverage, notes, metrics } = await compare();
    expect(coverage.sharedUsers).toBe(1);
    expect(notes).toContain("shared_users");
    expect(metrics.crashes.count).toEqual({ baseline: 0, candidate: 1 });
  });

  it("follows an update that restarts the app inside a session", async () => {
    const [a, b] = ["019a0000-0000-7000-8000-00000000000a", "019a0000-0000-7000-8000-00000000000b"];
    const on = (updateId: string) => ctx("1.0.0", { updateId });
    await ingest([
      ...[200, 30].flatMap((at) => [session("x", at, on(a)), session("y", at, on(b))]),
      session("restarted", 100, on(a)),
      // The same session goes on with the new update, which crashes. The session itself still says the first one.
      during("restarted", 100, on(b), track("home")),
      during("restarted", 100, on(b), error(true)),
    ]);
    const { sides, metrics } = await compare({ baseline: { updateId: a }, candidate: { updateId: b.toUpperCase() } });
    expect([sides.baseline.users, sides.candidate.users]).toEqual([2, 2]);
    expect(metrics.crashes.count).toEqual({ baseline: 0, candidate: 1 });
    expect(metrics.crashes.sessions).toEqual({
      baseline: { total: 2, crashed: 0, mixed: 1, rate: 0 },
      candidate: { total: 2, crashed: 0, mixed: 0, rate: 0 },
    });
  });

  it("keeps what an update was offered to apart from who ran it", async () => {
    const id = "019a0000-0000-7000-8000-00000000000b";
    db.prepare(
      `INSERT INTO ota_updates (app_id, id, channel, platform, runtime_version, created_at, published_at, key_id, signature, manifest)
       VALUES (?, ?, 'production', 'ios', '1', 1, 1, 'main', 's', '{}')`,
    ).run(created.id, id);
    db.prepare(
      "INSERT INTO ota_rollouts (app_id, update_id, status, percentage, revision, started_at, updated_at) VALUES (?, ?, 'paused', 25, 2, 1, 1)",
    ).run(created.id, id);
    const old = ctx("1.0.0", { updateId: "embedded" });
    await ingest([
      ...people("a", 9).flatMap((user) => [200, 30].map((at) => session(user, at, old))),
      ...[200, 30].map((at) => session("b", at, ctx("1.0.0", { updateId: id }))),
    ]);
    const { sides } = await compare({ baseline: { updateId: "embedded" }, candidate: { updateId: id } });
    expect(sides.candidate).toMatchObject({ observedShare: 0.1, offered: { percentage: 25, status: "paused" } });
    expect(sides.baseline.offered).toBeNull();
  });

  it("filters both sides alike and never guesses an unknown environment", async () => {
    const at = (version: string, environment?: string) => ctx(version, environment ? { environment } : {});
    await ingest(
      [200, 30].flatMap((ago) => [
        session("a", ago, at("1.0.0", "production")),
        session("b", ago, at("2.0.0", "production")),
        session("staging", ago, at("2.0.0", "staging")),
        session("silent", ago, at("2.0.0")),
        session("android", ago, { ...at("2.0.0", "production"), platform: "android" }),
      ]),
    );
    const { sides, coverage, notes } = await compare({ segment: { environment: "production" } });
    expect([sides.baseline.users, sides.candidate.users]).toEqual([1, 1]);
    expect(coverage).toMatchObject({ total: 6, compared: 4, unknown: 2 });
    expect(notes).toContain("unknown_records");
  });

  it("can keep only people who were already using the app, or only new ones", async () => {
    await ingest([
      ...[200, 30].flatMap((at) => [session("a", at, one), session("b", at, two)]),
      session("loyal", 300, one),
      session("loyal", 100, two),
      session("newcomer", 100, two),
    ]);
    const users = async (kind: string) => {
      const { sides } = await compare({ window: { mode: "concurrent", days: 10 }, segment: { users: kind } });
      return [sides.baseline.users, sides.candidate.users];
    };
    expect(await users("all")).toEqual([1, 3]);
    expect(await users("returning")).toEqual([0, 1]);
    expect(await users("new")).toEqual([1, 2]);
  });
});

describe("crashes and errors", () => {
  it("reports a clear difference with its interval", async () => {
    const { old, fresh, events } = both(150);
    await ingest([
      ...events,
      ...old.slice(0, 3).map((user) => during(user, 100, one, error(true))),
      ...fresh.slice(0, 30).map((user) => during(user, 100, two, error(true))),
      ...fresh.slice(0, 2).map((user) => during(user, 100, two, error(false))),
    ]);
    const { metrics } = await compare();
    const { crashes, errors } = metrics;
    expect(crashes).toMatchObject({ result: "worse", reason: null, count: { baseline: 3, candidate: 30 } });
    expect(crashes.users).toEqual({ baseline: 151, candidate: 151 });
    expect(crashes.difference.value).toBeCloseTo(27 / 151, 5);
    expect(crashes.difference.low).toBeGreaterThan(0.1);
    expect(crashes.difference.high).toBeLessThan(0.26);
    expect(crashes.sessions.candidate).toMatchObject({ total: 152, crashed: 30 });
    expect(errors).toMatchObject({ result: "no_clear_difference", count: { baseline: 0, candidate: 2 } });
  });

  it("counts apart the crashes without a session and the people without analytics consent", async () => {
    const { events, fresh } = both(120);
    await ingest([
      ...events,
      { ...error(true), userId: fresh[0], ts: now - 90 * HOUR, ctx: two },
      { ...error(true), userId: "no-analytics", ts: now - 90 * HOUR, ctx: two },
      { ...error(false), userId: "no-analytics", ts: now - 90 * HOUR, ctx: two },
      // It may be of either version: the report does not say.
      { ...error(true), userId: "nobody-knows", ts: now - 90 * HOUR, ctx: { platform: "ios" } },
    ]);
    const { metrics, sides, notes } = await compare();
    expect(sides.candidate.users).toBe(121);
    expect(metrics.crashes).toMatchObject({
      count: { baseline: 0, candidate: 0 },
      detached: { baseline: { reports: 0, users: 0 }, candidate: { reports: 2, users: 2 } },
      unplaced: 1,
      result: "no_clear_difference",
    });
    expect(metrics.outside).toEqual({ baseline: 0, candidate: 1 });
    expect(notes).toContain("detached_fatals");
  });

  it("does not take silence or a small sample for good news", async () => {
    await ingest(both(120).events);
    const silent = (await compare()).metrics;
    expect(silent.crashes).toMatchObject({ result: "insufficient", reason: "no_data" });
    expect(silent.startup.p50.reason).toBe("no_data");
    expect(silent.purchases.reason).toBe("no_data");
    expect(silent).toMatchObject({ conversion: null, activation: null, funnel: null });

    await reset();
    const { events, fresh } = both(20);
    await ingest([...events, ...fresh.map((user) => during(user, 100, two, error(true)))]);
    const few = (await compare()).metrics.crashes;
    expect(few).toMatchObject({ result: "insufficient", reason: "few_users", difference: null });
    expect(few.candidate.value).toBeCloseTo(20 / 21, 5);
  });
});

describe("what people did", () => {
  it("counts conversions made on the same release, by people who had the whole follow-up", async () => {
    const { events, old, fresh } = both(150);
    const late = people("late", 5);
    await ingest([
      ...events,
      ...old.slice(0, 60).map((user) => during(user, 100, one, track("checkout", { plan: "pro" }))),
      ...fresh.slice(0, 15).map((user) => during(user, 100, two, track("checkout", { plan: "pro" }))),
      ...fresh.slice(20, 40).map((user) => during(user, 100, two, track("checkout", { plan: "free" }))),
      // Too late, and on a release other than the one they are counted in.
      { ...during(fresh[50]!, 100, two, track("checkout", { plan: "pro" })), ts: now - 70 * HOUR },
      during(fresh[51]!, 100, one, track("checkout", { plan: "pro" })),
      ...late.map((user) => session(user, 10, two)),
      session("old-edge", 5, one),
    ]);
    const conversion = { event: "checkout", where: [{ property: "plan", op: "eq", value: "pro" }] };
    const result = (await compare({ conversion })).metrics.conversion;
    expect(result).toMatchObject({ event: "checkout", filtered: true, result: "worse", count: { candidate: 15 } });
    // That person was also seen on the old release, where the event counts.
    expect(result.count.baseline).toBe(61);
    expect(result.waiting).toEqual({ baseline: 0, candidate: 5 });
    expect((await compare({ conversion: "missing" })).metrics.conversion.reason).toBe("no_data");
    const tooSoon = await compare({ conversion: "checkout", followUpHours: 500 });
    expect(tooSoon.metrics.conversion).toMatchObject({ result: "insufficient", reason: "follow_up" });
  });

  it("measures activation only in people whose first session was on that release", async () => {
    await ingest([
      ...[200, 30].flatMap((at) => [session("a", at, one), session("b", at, two)]),
      ...people("n", 3).flatMap((user) => [session(user, 100, two), during(user, 100, two, track("activated"))]),
      session("updated", 150, one),
      session("updated", 100, two),
      during("updated", 100, two, track("activated")),
    ]);
    const { activation } = (await compare({ activation: "activated" })).metrics;
    expect(activation).toMatchObject({ users: { baseline: 2, candidate: 4 }, count: { baseline: 0, candidate: 3 } });
  });

  it("credits a purchase to what its buyer was last seen running", async () => {
    const buyers = ["buys", "renews", "trial", "sandbox", "android", "refund"];
    await ingest([
      ...[200, 30].flatMap((at) => [session("a", at, one), session("b", at, two)]),
      ...buyers.map((user) => session(user, 100, two)),
      session("moved", 100, one),
      session("moved", 95, two),
      session("elsewhere", 100, two),
      session("elsewhere", 95, ctx("3.0.0")),
    ]);
    purchase("buys", 90);
    purchase("renews", 90, { type: "RENEWAL" });
    purchase("trial", 90, { price_usd: 0 });
    purchase("sandbox", 90, { environment: "SANDBOX" });
    purchase("android", 90, { store: "PLAY_STORE" });
    purchase("refund", 90, { price_usd: -9.99, type: "CANCELLATION" });
    purchase("moved", 90);
    purchase("elsewhere", 90);
    purchase(null, 90);
    const { metrics, notes } = await compare();
    expect(metrics.purchases).toMatchObject({
      count: { baseline: 0, candidate: 2 },
      unattributed: 2,
      withoutUser: 1,
    });
    expect(notes).toContain("unattributed_purchases");
  });

  it("only follows a funnel while the person stays on the release", async () => {
    const go = (user: string, release: object, name: string, minutes: number) => ({
      ...during(user, 100, release, track(name)),
      ts: now - 100 * HOUR + minutes * 60_000,
    });
    const { events, old, fresh } = both(120);
    await ingest([
      ...events,
      ...old.flatMap((user) => [go(user, one, "cart", 1), go(user, one, "paid", 2)]),
      ...fresh.flatMap((user, i) => [go(user, two, "cart", 1), go(user, i < 60 ? two : ctx("3.0.0"), "paid", 2)]),
      // It has just started, so it has not failed to finish.
      session("old-edge", 1, one),
      session("new-edge", 1, two),
      during("new-edge", 1, two, track("cart")),
    ]);
    const { funnel } = (await compare({ funnel: { steps: ["cart", "paid"], windowHours: 24 } })).metrics;
    expect(funnel.users).toEqual({ baseline: 120, candidate: 120 });
    expect(funnel.steps[1]).toMatchObject({ count: { baseline: 120, candidate: 60 }, comparison: { result: "worse" } });
    expect(funnel.steps[1].comparison.difference.value).toBe(-0.5);
  });
});

describe("speed", () => {
  it("compares p50 and p95 of startup, each screen and each request", async () => {
    const { events, old, fresh } = both(150);
    const measure = (users: string[], release: object, scale: number) =>
      users.flatMap((user, i) =>
        [
          perf("app.start", (1000 + i) * scale),
          perf("screen.load", 200 + i, { screen: "Home" }),
          perf("screen.load", (300 + i) * scale, { screen: "Cart" }),
          perf("http.request", 100 + i, { method: "GET", host: "example.invalid", path: "/a", status: i < 15 ? 500 : 200 }),
        ].map((event) => during(user, 100, release, event)),
      );
    await ingest([
      ...events,
      ...measure(old, one, 1),
      ...measure(fresh, two, 1.5),
      ...old.slice(0, 40).map((user) => during(user, 100, one, perf("app.start", 5, { source: "process" }))),
      ...old.slice(0, 40).map((user) => during(user, 100, one, perf("app.start", 5, { type: "warm" }))),
    ]);
    const { startup, screens, http } = (await compare()).metrics;
    expect(startup).toMatchObject({
      source: "sdk_init",
      leftOut: 40,
      users: { baseline: 150, candidate: 150 },
      p50: { result: "worse", change: 0.5 },
      p95: { result: "worse" },
    });
    expect(startup.p50.baseline.low).toBeLessThan(startup.p50.baseline.value);
    expect(startup.p50.difference.low).toBeGreaterThan(0);
    const byScreen = Object.fromEntries(screens.rows.map((x: any) => [x.screen, x.p50.result]));
    expect(byScreen).toEqual({ Home: "no_clear_difference", Cart: "worse" });
    expect(http.rows).toHaveLength(1);
    expect(http.rows[0]).toMatchObject({ path: "/a", samples: { baseline: 150, candidate: 150 } });
    expect(http.rows[0].failureRate).toEqual({ baseline: 0.1, candidate: 0.1 });
  });

  it("never compares app starts that count from different moments", async () => {
    const { events, old, fresh } = both(40);
    await ingest([
      ...events,
      ...old.map((user) => during(user, 100, one, perf("app.start", 500, { source: "sdk_init" }))),
      ...fresh.map((user) => during(user, 100, two, perf("app.start", 1500, { source: "process" }))),
    ]);
    expect((await compare()).metrics.startup).toMatchObject({
      source: null,
      leftOut: 80,
      p50: { result: "insufficient", reason: "different_sources" },
    });
  });
});

describe("the request", () => {
  const send = (body: unknown, bearer?: string) =>
    api(`/api/apps/${created.id}/release-comparison`, { body, ...(bearer ? { bearer } : {}) });

  it("refuses sides that could share a record, and anything it does not know", async () => {
    const base = { platform: "ios", baseline: V1, candidate: V2 };
    const wrong = [
      { ...base, candidate: V1 },
      { ...base, candidate: { updateId: "x" } },
      { ...base, candidate: {} },
      { ...base, platform: undefined },
      { ...base, segment: { enviroment: "production" } },
      { ...base, window: { mode: "historical", baseline: { from: "2026-02-30", to: "2026-03-01" } } },
      { ...base, window: { mode: "concurrent", range: { from: "2026-02-02", to: "2026-02-01" } } },
      { ...base, window: { mode: "concurrent", range: { from: "2999-01-01", to: "2999-01-02" } } },
    ];
    for (const body of wrong)
      expect(await send(body)).toMatchObject({ status: 400, body: { error: "Invalid release comparison" } });
    expect((await send({ ...base, candidate: V1 })).body.detail).toContain("candidate: Both sides must name the same field");
  });

  it("needs to be able to read that app, and never shows people", async () => {
    await ingest([200, 30].flatMap((at) => [session("ana@example.com", at, one), session("b", at, two)]));
    const other = (await api("/api/apps", { body: { name: "Other" } })).body;
    const token = async (scopes: string[], appIds: string[]) =>
      (await api("/api/access/tokens", { body: { name: scopes[0], scopes, appIds } })).body.secret as string;
    const base = { platform: "ios", baseline: V1, candidate: V2 };
    expect((await send(base, await token(["read"], [other.id]))).status).toBe(404);
    expect((await send(base, await token(["ota"], [created.id]))).status).toBe(403);
    const allowed = await send(base, await token(["read"], [created.id]));
    expect(allowed.status).toBe(200);
    expect(JSON.stringify(allowed.body)).not.toContain("ana@example.com");
    const elsewhere = await api(`/api/apps/${other.id}/release-comparison`, { body: base });
    expect(elsewhere.body).toMatchObject({ metrics: null, coverage: { total: 0 } });
  });

  it("lists what was seen on each platform, to choose from", async () => {
    await ingest([
      session("a", 100, ctx("1.0.0", { updateId: "ABC", environment: "production" })),
      session("a", 50, two),
      during("a", 50, ctx("2.0.0", { updateId: "def" }), track("home")),
      session("b", 50, two),
      session("c", 50, { platform: "android", appVersion: "9" }),
    ]);
    const { body } = await api(`/api/apps/${created.id}/release-comparison/options?days=20`);
    const ios = body.platforms.find((x: any) => x.platform === "ios");
    expect(body.platforms).toHaveLength(2);
    expect(ios.appVersion.map((x: any) => [x.value, x.users])).toEqual([
      ["2.0.0", 2],
      ["1.0.0", 1],
    ]);
    expect(ios.updateId.map((x: any) => x.value)).toEqual(["def", "abc"]);
    expect(ios.environment).toEqual([{ value: "production", users: 1, firstSeen: now - 100 * HOUR, lastSeen: now - 100 * HOUR }]);
  });
});
