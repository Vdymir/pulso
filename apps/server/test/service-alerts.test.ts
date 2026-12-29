// What people are told about incidents: once, in order, together, and never what was not true or could not be corrected.
import { describe, expect, it } from "bun:test";
import { DISCORD, SLACK, TEAMS } from "./helpers/alerts.ts";
import { destinations, HOOK, HOOK2, watch, watchedService } from "./helpers/incidents.ts";
import { MINUTE, monitorServer, SECOND } from "./helpers/monitors.ts";

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const setup = async (options: Parameters<typeof watchedService>[0] = {}, rule: object = {}) => {
  const s = await watchedService(options);
  return { ...s, ruleId: (await s.rule(rule)).id as string };
};

describe("an outage", () => {
  it("is told once when it is confirmed and once when it recovers", async () => {
    const s = await setup();
    await s.run(5 * MINUTE);
    s.down();
    await s.run(2 * MINUTE);
    expect(s.told()).toEqual([]);
    await s.run(20 * MINUTE);
    expect(s.told()).toEqual(["service_down"]);
    const [incident] = await s.incidents();
    const { body } = s.mail.sent[0]!;
    expect(body.title).toBe("[Shop] Service down");
    expect(body.text).toContain("checkout-api (production), health: down since 2026-12-28 12:06 UTC: unexpected status (503)");
    expect(body.url).toBe(`https://pulso.example.invalid/#/apps/${s.appId}/services/incidents/${incident.id}`);
    expect((await s.detail(incident.id)).notices).toMatchObject([{ destination: "hook", stage: "down", down: "sent" }]);
    s.up();
    await s.run(10 * MINUTE);
    expect(s.told()).toEqual(["service_down", "service_recovered"]);
    expect(s.mail.sent[1]!.body.text).toContain("down from 2026-12-28 12:06 UTC to 2026-12-28 12:28 UTC, 22 min in all");
    await s.run(HOUR);
    expect(s.told()).toHaveLength(2);
  });

  it("is not told without a rule, nor in another environment, nor to a rule that is off", async () => {
    const s = await watchedService();
    await s.rule({ environment: "staging" });
    await s.rule({ enabled: false, destinations: ["second"] });
    s.down();
    await s.run(10 * MINUTE);
    expect(s.mail.sent).toEqual([]);
    // A new rule tells what is down now.
    await s.rule({ environment: "production" });
    await s.run(MINUTE);
    expect(s.told()).toEqual(["service_down"]);
  });

  it("does not make tickets, which nobody would close", async () => {
    const s = await watchedService();
    const body = { name: "Services", kind: "service", destinations: ["issues"] };
    expect((await s.call(`${s.base}/alerts`, "POST", body)).status).toBe(400);
  });

  it("is reminded three times at most", async () => {
    const s = await setup();
    s.down();
    await s.run(4 * MINUTE);
    // Checked once an hour, so that the clock can jump.
    await s.edit({ intervalSeconds: 3600 });
    for (let i = 0; i < 30; i++) {
      s.clock.now += HOUR;
      await s.run(MINUTE);
    }
    expect(s.told()).toEqual(["service_down", "service_reminder", "service_reminder", "service_reminder"]);
    expect(s.mail.sent[1]!.body.title).toBe("[Shop] Service still down");
  });

  it("is not reminded once somebody takes care of it, but its recovery is told", async () => {
    const s = await setup();
    s.down();
    await s.run(4 * MINUTE);
    const [{ id }] = (await s.incidents()) as [any];
    await s.call(`${s.base}/service-incidents/${id}/acknowledgement`, "PUT");
    await s.run(70 * MINUTE);
    s.up();
    await s.run(4 * MINUTE);
    expect(s.told()).toEqual(["service_down", "service_recovered"]);
  });

  it("does not repeat itself while it flaps, and says at the end that it recovered", async () => {
    const s = await setup();
    for (let i = 0; i < 12; i++) {
      s.down();
      await s.run(4 * MINUTE);
      s.up();
      await s.run(4 * MINUTE);
    }
    // The second recovery waits until it lasts, and an hour later there is a reminder.
    const told = ["service_down", "service_recovered", "service_down", "service_reminder"];
    expect(s.told()).toEqual(told);
    expect(s.mail.sent[2]!.body.text).toContain("down again. The incident began at 2026-12-28 12:01 UTC");
    await s.run(40 * MINUTE);
    expect(s.told()).toEqual([...told, "service_recovered"]);
  });

  it("says that nobody knows more when it stops being watched", async () => {
    const s = await setup();
    s.down();
    await s.run(4 * MINUTE);
    await s.edit({ paused: true });
    await s.run(MINUTE);
    expect(s.told()).toEqual(["service_down", "service_ended"]);
    expect(s.mail.sent[1]!.body.text).toContain("the monitor was paused. Nobody knows whether it recovered");
  });

  it("is not told as over or as new while nobody can look", async () => {
    const s = await setup();
    s.down();
    await s.run(4 * MINUTE);
    s.blind();
    await s.run(2 * HOUR);
    expect(s.told()).toEqual(["service_down"]);
    s.clock.now += DAY;
    await s.run(MINUTE);
    expect(s.told()).toEqual(["service_down", "service_ended"]);
    expect(s.mail.sent[1]!.body.text).toContain("there were no results for too long");
  });
});

describe("many at once", () => {
  it("are one message that says how many", async () => {
    const s = await setup();
    for (let i = 0; i < 29; i++) await s.monitor(s.appId, s.serviceId, { name: `m${i}`, url: `https://h${i}.example.invalid/` });
    await s.run(2 * MINUTE);
    const check = async (kind: string) => {
      const found = s.mail.sent.filter((x) => x.body.kind === kind);
      expect(found.length).toBeLessThanOrEqual(3);
      expect(found.reduce((sum, x) => sum + x.body.facts.total, 0)).toBe(30);
      for (const { body } of found) expect(body.facts.items.length).toBeLessThanOrEqual(5);
    };
    s.down();
    await s.run(9 * MINUTE);
    expect((await s.list()).open).toBe(30);
    await check("service_down");
    s.up();
    await s.run(9 * MINUTE);
    await check("service_recovered");
  });
});

describe("a delivery that fails", () => {
  it("is tried again without holding the other destinations", async () => {
    const s = await setup({}, { destinations: ["hook", "second"] });
    s.mail.answer = (url) => (url === HOOK ? 503 : 200);
    s.down();
    await s.run(4 * MINUTE);
    expect([s.told(HOOK), s.told(HOOK2)]).toEqual([[], ["service_down"]]);
    s.mail.answer = () => 200;
    await s.run(6 * MINUTE);
    expect([s.told(HOOK), s.told(HOOK2)]).toEqual([["service_down"], ["service_down"]]);
  });

  it("is replaced by the recovery when it is no longer true, and never arrives after it", async () => {
    const s = await setup();
    s.mail.answer = () => "hang up";
    s.down();
    await s.run(4 * MINUTE);
    s.up();
    await s.run(5 * MINUTE);
    s.mail.answer = () => 200;
    await s.run(HOUR);
    expect(s.told()).toEqual(["service_recovered"]);
    const found = s.db.prepare("SELECT status FROM alert_deliveries WHERE kind = 'service_down'").all();
    expect(found).toEqual([{ status: "suppressed" }]);
  });

  it("does not tell a recovery of something that was refused for good", async () => {
    const s = await setup();
    s.mail.answer = () => 404;
    s.down();
    await s.run(4 * MINUTE);
    s.mail.answer = () => 200;
    s.up();
    await s.run(10 * MINUTE);
    expect(s.told()).toEqual([]);
  });
});

describe("a restart", () => {
  it("at any point repeats nothing and forgets nothing", async () => {
    // One server checks. Each decision and each delivery is of another one, which just began on the same database.
    const s = await setup();
    const sent: string[] = [];
    const fresh = async (work: (next: ReturnType<typeof watch>) => unknown) => {
      const next = watch(await monitorServer({ db: s.db, clock: s.clock, destinations }), s);
      await work(next);
      sent.push(...next.told());
    };
    const steps = async (minutes: number) => {
      for (let i = 0; i < minutes * 4; i++) {
        s.clock.now += 15 * SECOND;
        await s.tick();
        await fresh((next) => next.app.serviceAlerts.tick());
        await fresh((next) => next.notify());
      }
    };
    await steps(2);
    s.down();
    await steps(6);
    s.up();
    await steps(6);
    expect(sent).toEqual(["service_down", "service_recovered"]);
  }, 20_000);

  it("with two processes on one database still tells it once", async () => {
    const s = await setup();
    const two = watch(await monitorServer({ db: s.db, clock: s.clock, destinations }), s);
    s.down();
    two.down();
    for (let i = 0; i < 6 * 60; i++) {
      s.clock.now += SECOND;
      await Promise.all([s.tick(), two.tick()]);
      if (i % 30 > 0) continue;
      s.app.serviceAlerts.tick();
      two.app.serviceAlerts.tick();
      await s.notify();
    }
    expect([...s.told(), ...two.told()]).toEqual(["service_down"]);
  });
});

describe("names that people write", () => {
  it("cannot break a line, change its order or become a link in any channel", async () => {
    const evil = "api\u202e](https://evil.example) <!channel> <b>@everyone</b>\u2028*x*";
    const types = [
      { type: "slack", url: SLACK },
      { type: "teams", url: TEAMS },
      { type: "discord", url: DISCORD },
      { type: "webhook", url: HOOK },
      {
        type: "email",
        endpoint: "https://mail.example.invalid/x",
        apiKey: "re_key_0123456789",
        from: "a@example.invalid",
        to: ["b@example.invalid"],
      },
      { type: "telegram", botToken: "123456:abcdefghijklmnopqrstuvwxyz0123456789", chatId: "42" },
    ].map((x) => ({ id: x.type, name: x.type, ...x }));
    const s = await monitorServer({ destinations: types });
    const appId = await s.createApplication("Shop");
    const serviceId = await s.service(appId, "plain");
    s.db.prepare("UPDATE services SET name = ? WHERE id = ?").run(evil, serviceId);
    const { id } = await s.monitor(appId, serviceId);
    const w = watch(s, { appId, serviceId, id });
    // A rule takes five destinations at most.
    for (const some of [types.slice(0, 3), types.slice(3)]) await w.rule({ destinations: some.map((x) => x.id) });
    w.down();
    await w.run(5 * MINUTE);
    expect(w.mail.sent).toHaveLength(types.length);
    // The facts of a webhook are data for a program, as in the API. Everything that people read is clean.
    for (const { body } of w.mail.sent) expect(JSON.stringify({ ...body, facts: null })).not.toMatch(/[\u202e\u2028]/);
    const bodyOf = (name: string) => w.mail.sent.find((x) => x.url.includes(name))!;
    expect(bodyOf("slack").raw).not.toContain("<!channel>");
    expect(bodyOf("discord").raw).not.toContain("](https://evil");
    expect(bodyOf("discord").body.allowed_mentions).toEqual({ parse: [] });
    // Plain text.
    expect(bodyOf("mail").body.html).toBeUndefined();
  });
});
