import { beforeEach, describe, expect, it } from "bun:test";
import { describe as describeNotification, signature, TEST_LIMIT } from "../src/alerts.ts";
import { isoDate } from "../src/digests.ts";
import { DAY, nowMillis } from "../src/util.ts";
import {
  api,
  appId,
  createdAt,
  db,
  digest,
  dispatch,
  event,
  facts,
  fake,
  HOUR,
  issue,
  purchase,
  reset,
  rows,
  SECRET,
  sent,
  session,
} from "./helpers/digests.ts";

beforeEach(reset);

describe("content", () => {
  const seed = (yesterday: number) => {
    createdAt(yesterday - 30 * DAY);
    const before = yesterday - DAY;
    session(before - 5 * DAY, "old");
    event(before - 5 * DAY, "checkout");
    purchase(before - 5 * DAY, 1);
    for (const user of ["u1", "u2"]) session(before, user);
    session(before, "u1", true);
    for (const user of ["u1", "u2", "u3"]) session(yesterday, user);
    session(yesterday, "u1", true);
    for (let i = 0; i < 4; i++) event(yesterday, "checkout");
    for (let i = 0; i < 2; i++) event(before, "checkout");
    event(yesterday, "signup");
    event(yesterday, "Home", "u1", "screen");
    issue(yesterday, "TypeError", "boom for ana@example.com", ["user-42", "user-43"]);
    issue(yesterday, "RangeError", "one", ["user-42"]);
    issue(yesterday, "Error", "two", [null]);
    issue(yesterday, "Error", "three", [null]);
    issue(before, "Error", "earlier", ["user-42"]);
    purchase(yesterday, 10);
    purchase(yesterday, -2.5);
    purchase(yesterday, 99, "SANDBOX");
    purchase(before, 5);
  };

  it("matches the dashboard's numbers and compares them with the period before", async () => {
    fake.clock = nowMillis();
    const yesterday = Math.floor(fake.clock / DAY) * DAY - DAY / 2;
    seed(yesterday);
    const id = (await digest()).body.id;
    expect((await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" })).status).toBe(202);
    const f = facts();
    expect(f).toMatchObject({
      test: true,
      timeZone: "UTC",
      from: isoDate(yesterday / DAY - 0.5),
      activeUsers: { value: 3, previous: 2, change: 50 },
      sessions: { value: 4, previous: 3, change: 33.3 },
      crashFreeSessions: { value: 75, previous: 66.67, change: 8.33 },
      newIssues: { value: 4, previous: 1, change: 300 },
      netRevenue: { value: 7.5, previous: 5, change: 50 },
      topEvents: [
        { name: "checkout", value: 4, previous: 2, change: 100 },
        { name: "signup", value: 1, previous: 0, change: null },
      ],
    });
    expect(f.topIssues).toHaveLength(3);
    expect(f.topIssues.slice(0, 2)).toEqual([
      { type: "TypeError", title: "boom for [email]", users: 2 },
      { type: "RangeError", title: "one", users: 1 },
    ]);

    // Nothing was recorded today, so the dashboard's last two days are exactly the digest's day.
    const overview = (await api(`/api/apps/${appId}/overview?days=2`)).body;
    expect(overview.kpis.activeUsers).toBe(f.activeUsers.value);
    expect(overview.kpis.sessions).toBe(f.sessions.value);
    expect(overview.kpis.crashFreeSessions * 100).toBe(f.crashFreeSessions.value);
    expect(overview.kpis.netRevenue).toBe(f.netRevenue.value);
    expect(overview.topEvents.map((e: any) => [e.name, e.count])).toEqual(f.topEvents.map((e: any) => [e.name, e.value]));
    const issues = (await api(`/api/apps/${appId}/issues?days=2`)).body;
    for (const top of f.topIssues) expect(issues.find((i: any) => i.type === top.type && i.users === top.users)).toBeDefined();
  });

  it("carries no personal data", async () => {
    fake.clock = nowMillis();
    seed(Math.floor(fake.clock / DAY) * DAY - DAY / 2);
    event(Math.floor(fake.clock / DAY) * DAY - DAY / 2, "invite bob@example.com");
    const id = (await digest({ destinations: ["hook", "slack", "discord", "mail"] })).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    await dispatch();
    expect(sent).toHaveLength(4);
    const everything = sent.map((s) => s.body).join("\n") + rows()[0]?.payload;
    for (const secret of ["ana@example.com", "bob@example.com", "user-42", "secretFile"])
      expect(everything).not.toContain(secret);
  });

  it("says only what the app uses", async () => {
    fake.clock = nowMillis();
    seed(Math.floor(fake.clock / DAY) * DAY - DAY / 2);
    const send = async (modules: string[]) => {
      await api(`/api/apps/${appId}`, { method: "PATCH", body: { modules } });
      const id = (await digest()).body.id;
      await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
      const row = rows().find((r) => r.digest_id === id);
      return JSON.parse(row?.payload ?? "{}") as Parameters<typeof describeNotification>[0] & { facts: any };
    };
    const errors = await send(["errors"]);
    // This app does send sessions, so there is a crash-free rate to talk about.
    expect(errors.facts).toMatchObject({ newIssues: { value: 4 }, crashFreeSessions: { value: 75 }, topEvents: [] });
    for (const hidden of ["activeUsers", "sessions", "netRevenue"]) expect(errors.facts).not.toHaveProperty(hidden);
    expect(describeNotification(errors).lines.join("\n")).not.toMatch(/Active users|Sessions:|revenue|no data/);

    const usage = await send(["analytics", "revenue"]);
    expect(usage.facts).toMatchObject({ activeUsers: { value: 3 }, netRevenue: { value: 7.5 }, topIssues: [] });
    for (const hidden of ["crashFreeSessions", "newIssues"]) expect(usage.facts).not.toHaveProperty(hidden);

    db.prepare("DELETE FROM sessions").run();
    expect((await send(["errors"])).facts).not.toHaveProperty("crashFreeSessions");
  });

  it("says there is no data instead of 0% or an endless change", async () => {
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    const empty = { value: null, previous: null, change: null };
    expect(facts()).toMatchObject({
      activeUsers: empty,
      sessions: empty,
      crashFreeSessions: empty,
      newIssues: empty,
      topEvents: [],
      topIssues: [],
    });
    expect(facts()).not.toHaveProperty("netRevenue");
    const lines = describeNotification(JSON.parse(rows()[0]?.payload ?? "{}")).lines;
    expect(lines).toContain("Crash-free sessions: no data");
    expect(lines.join("\n")).not.toContain("%");
    expect(lines.join("\n")).not.toContain("revenue");
  });

  it("does not compare with a period the app was not sending data for", async () => {
    createdAt(fake.clock - DAY - 2 * HOUR);
    session(fake.clock - DAY, "u1");
    purchase(fake.clock - DAY, 3);
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    expect(facts().sessions).toEqual({ value: 1, previous: null, change: null });
    expect(facts().netRevenue).toEqual({ value: 3, previous: null, change: null });
    expect(describeNotification(JSON.parse(rows()[0]?.payload ?? "{}")).lines).toContain("Sessions: 1 (no earlier data)");
  });

  it("does not compare issues that error retention has already deleted", async () => {
    createdAt(fake.clock - 30 * DAY);
    session(fake.clock - 10 * DAY, "u1");
    db.prepare("INSERT INTO app_privacy (app_id, errors_days, updated_at) VALUES (?, 2, ?)").run(appId, fake.clock);
    const id = (await digest()).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    expect(facts().newIssues).toEqual({ value: 0, previous: null, change: null });
  });

  it("uses the existing envelope, signature and renderers", async () => {
    createdAt(fake.clock - 30 * DAY);
    session(fake.clock - 10 * DAY, "u1");
    event(fake.clock - DAY, "a_<b>");
    const id = (await digest({ destinations: ["hook", "slack", "discord", "mail"], frequency: "weekly", weekday: 1 })).body.id;
    await api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    await dispatch();
    const to = (host: string) => sent.find((s) => s.url.includes(host)) as (typeof sent)[number];

    const hook = to("hooks.example.invalid");
    const body = JSON.parse(hook.body);
    expect(body).toMatchObject({
      type: "pulso.alert",
      version: 1,
      kind: "digest",
      app: { id: appId, name: "Shop" },
      title: "[Shop] Weekly digest (test)",
      url: `https://pulso.example.invalid/#/apps/${appId}/overview`,
      facts: { frequency: "weekly", from: "2026-06-03", to: "2026-06-09", timeZone: "UTC" },
    });
    expect(body.text).toStartWith("2026-06-03 to 2026-06-09 (UTC)\nChanges are against the 7 days before.");
    const timestamp = Number(hook.headers.get("x-pulso-timestamp"));
    expect(hook.headers.get("x-pulso-signature")).toBe(`sha256=${signature(SECRET, timestamp, hook.body)}`);

    expect(to("slack").body).toContain("Resumen semanal (prueba)");
    expect(to("slack").body).toContain("Sesiones: 0");
    expect(to("slack").body).toContain("a_&lt;b&gt;");
    expect(JSON.parse(to("discord").body).embeds[0].description).toContain("a\\_\\<b\\>");
    expect(JSON.parse(to("mail").body).subject).toBe("[Pulso] [Shop] Weekly digest (test)");

    const history = (await api(`/api/apps/${appId}/alerts`)).body.deliveries;
    expect(history[0]).toMatchObject({ kind: "digest", status: "sent", summary: "2026-06-03 to 2026-06-09 (UTC)" });
    const summary = async (query: string) => (await api(`/api/apps/${appId}/alerts${query}`)).body.deliveries[0].summary;
    expect(await summary("?locale=es")).toBe("Del 2026-06-03 al 2026-06-09 (UTC)");
    expect(await summary("?locale=fr")).toBe("2026-06-03 to 2026-06-09 (UTC)");
  });

  it("limits Send now like test notifications", async () => {
    const id = (await digest()).body.id;
    const send = () => api(`/api/apps/${appId}/digests/${id}/send`, { method: "POST" });
    for (let i = 0; i < TEST_LIMIT - 1; i++) expect((await send()).status).toBe(202);
    await api(`/api/apps/${appId}/alerts/test`, { method: "POST", body: { destination: "hook" } });
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Too many test notifications. Try again later." });
    expect((await api(`/api/apps/${appId}/alerts/test`, { method: "POST", body: { destination: "hook" } })).status).toBe(429);
    expect(rows()).toHaveLength(TEST_LIMIT);
    fake.clock += 11 * 60_000;
    expect((await send()).status).toBe(202);
  });
});
