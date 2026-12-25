import { beforeEach, describe, expect, it } from "bun:test";
import { CRASH_FREE_COOLDOWN_MS, RULE_HOURLY_LIMIT, signature, TEST_LIMIT } from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { shortId } from "../src/util.ts";
import {
  ADMIN,
  api,
  app,
  created,
  db,
  deliveries,
  destinations,
  dispatch,
  EMAIL_KEY,
  error,
  fake,
  ingest,
  reset,
  rule,
  SECRET,
  sent,
  type Sent,
  SLACK,
  TEAMS,
} from "./helpers/alerts.ts";

beforeEach(reset);

describe("alert rules API", () => {
  it("creates, updates and deletes rules and audits each change", async () => {
    const createdRule = await rule({ name: "Crashes", kind: "new_issue", destinations: ["slack"], fatalOnly: true });
    expect(createdRule.status).toBe(201);
    expect(createdRule.body).toMatchObject({ name: "Crashes", kind: "new_issue", fatalOnly: true, enabled: true, state: "ok" });
    const id = createdRule.body.id;

    const updated = await api(`/api/apps/${created.id}/alerts/${id}`, {
      method: "PUT",
      body: { name: "Crash-free", kind: "crash_free", destinations: ["slack", "oncall"], threshold: 99.5, enabled: false },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      kind: "crash_free",
      threshold: 99.5,
      windowHours: 24,
      minSessions: 100,
      enabled: false,
    });

    expect((await api(`/api/apps/${created.id}/alerts/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(`/api/apps/${created.id}/alerts/${id}`, { method: "DELETE" })).status).toBe(404);

    const log = (await api("/api/audit?action=alert")).body.entries;
    expect(log.map((e: { action: string }) => e.action)).toEqual(["alert.delete", "alert.update", "alert.create"]);
    expect(log[1]).toMatchObject({
      target: id,
      appId: created.id,
      details: { destinations: ["slack", "oncall"], enabled: false },
    });
  });

  it("refuses unknown destinations, URLs and invalid thresholds", async () => {
    expect((await rule({ name: "X", kind: "new_issue", destinations: ["nope"] })).body).toEqual({ error: "Unknown destination" });
    expect((await rule({ name: "X", kind: "new_issue", destinations: ["https://attacker.example.invalid/hook"] })).body).toEqual({
      error: "Unknown destination",
    });
    expect((await rule({ name: "X", kind: "crash_free", destinations: ["slack"], threshold: 120 })).status).toBe(400);
    expect((await rule({ name: "X", kind: "new_issue", destinations: [] })).status).toBe(400);
    expect((await rule({ name: "X", kind: "new_issue", destinations: ["slack", "slack"] })).status).toBe(400);
  });

  it("lets read-only principals see rules but not change them", async () => {
    await rule({ name: "Regressions", kind: "regression", destinations: ["slack"] });
    const read = (await api("/api/access/tokens", { method: "POST", body: { name: "ci", scopes: ["read", "write"] } })).body
      .secret;
    expect((await api(`/api/apps/${created.id}/alerts`, { bearer: read })).body.rules).toHaveLength(1);
    const denied = await api(`/api/apps/${created.id}/alerts`, {
      method: "POST",
      bearer: read,
      body: { name: "X", kind: "new_issue", destinations: ["slack"] },
    });
    expect(denied.status).toBe(403);
    const test = await api(`/api/apps/${created.id}/alerts/test`, {
      method: "POST",
      bearer: read,
      body: { destination: "slack" },
    });
    expect(test.status).toBe(403);
    expect((await api("/api/audit?action=access.denied")).body.entries).toHaveLength(2);
  });

  it("hides rules of apps outside a token's reach", async () => {
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    const scoped = (
      await api("/api/access/tokens", { method: "POST", body: { name: "one", scopes: ["read", "manage"], appIds: [other.id] } })
    ).body.secret;
    expect((await api(`/api/apps/${created.id}/alerts`, { bearer: scoped })).status).toBe(404);
    expect(
      (
        await api(`/api/apps/${created.id}/alerts`, {
          method: "POST",
          bearer: scoped,
          body: { name: "X", kind: "new_issue", destinations: ["slack"] },
        })
      ).status,
    ).toBe(404);
  });
});

describe("issue alerts", () => {
  it("notifies once per new issue, scrubbed of personal data", async () => {
    await rule({ name: "New issues", kind: "new_issue", destinations: ["ops-hook", "slack"] });
    await ingest([error()]);
    await ingest([error({ message: "same fingerprint again" })]);
    expect(deliveries().map((d) => [d.destination, d.kind, d.status])).toEqual([
      ["ops-hook", "new_issue", "pending"],
      ["slack", "new_issue", "pending"],
    ]);

    expect(await dispatch()).toEqual({ sent: 2, retry: 0, failed: 0 });
    expect(deliveries().every((d) => d.status === "sent" && d.attempts === 1)).toBe(true);
    expect(sent.map((s) => s.url)).toEqual(["https://hooks.example.invalid/pulso", SLACK]);
    expect(sent.every((s) => s.method === "POST" && s.redirect === "manual")).toBe(true);
    // Nothing about the server's own tracing reaches a third party.
    expect(sent.some((s) => s.headers.has("traceparent") || s.headers.has("b3"))).toBe(false);
    for (const s of sent) {
      expect(s.body).not.toContain("ana@example.com");
      expect(s.body).toContain("[email]");
    }
    const hook = sent[0] as Sent;
    const payload = JSON.parse(hook.body);
    expect(payload).toMatchObject({
      type: "pulso.alert",
      kind: "new_issue",
      app: { id: created.id, name: "Shop" },
      facts: { type: "TypeError", release: "2.3.0", fatal: 1 },
    });
    expect(payload.url).toStartWith(`https://pulso.example.invalid/#/apps/${created.id}/errors/`);
    const ts = Number(hook.headers.get("x-pulso-timestamp"));
    expect(hook.headers.get("x-pulso-signature")).toBe(`sha256=${signature(SECRET, ts, hook.body)}`);
    expect(hook.headers.get("x-pulso-delivery")).toBe(payload.id);

    // Nothing is left to send, and a second dispatch does not resend.
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 0 });
    expect(sent).toHaveLength(2);
  });

  it("skips non-fatal errors for fatal-only rules and ignores disabled rules", async () => {
    await rule({ name: "Fatal", kind: "new_issue", destinations: ["slack"], fatalOnly: true });
    await rule({ name: "Off", kind: "new_issue", destinations: ["discord"], enabled: false });
    await ingest([error({ fatal: false, fingerprint: "handled" })]);
    expect(deliveries()).toHaveLength(0);
    await ingest([error({ fingerprint: "fatal" })]);
    expect(deliveries().map((d) => d.destination)).toEqual(["slack"]);
  });

  it("notifies when a resolved issue regresses, once per regression", async () => {
    await rule({ name: "Regressions", kind: "regression", destinations: ["discord"] });
    await ingest([error()]);
    expect(deliveries()).toHaveLength(0);
    const issue = (db.prepare("SELECT id FROM issues").get() as { id: string }).id;
    await api(`/api/apps/${created.id}/issues/${issue}`, { method: "PATCH", body: { status: "resolved" } });
    await ingest([error(), error()]);
    await ingest([error()]);
    expect(deliveries().map((d) => d.kind)).toEqual(["regression"]);

    // Resolved again and back: a new regression, a new notification.
    await api(`/api/apps/${created.id}/issues/${issue}`, { method: "PATCH", body: { status: "resolved" } });
    await ingest([error()]);
    expect(deliveries().map((d) => d.kind)).toEqual(["regression", "regression"]);

    await dispatch();
    const discord = JSON.parse((sent[0] as Sent).body);
    expect(discord.allowed_mentions).toEqual({ parse: [] });
    expect(discord.embeds[0].title).toBe("[Shop] Regresión");
  });

  it("posts an Adaptive Card to Teams that shows text from the app as it is", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["teams"] });
    await ingest([error({ message: "**bold** [link](https://evil.example.invalid) <at>everyone</at>" })]);
    // Workflows takes the request first and posts the message later.
    fake.reply = 202;
    expect(await dispatch()).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect((sent[0] as Sent).url).toBe(new URL(TEAMS).href);
    const message = JSON.parse((sent[0] as Sent).body);
    expect(message.type).toBe("message");
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
    const card = message.attachments[0].content;
    expect(card).toMatchObject({ type: "AdaptiveCard", version: "1.2", msteams: { width: "Full" } });
    // A mention only pings when the card declares it.
    expect(card.msteams.entities).toBeUndefined();
    // RichTextBlock has no Markdown; TextBlock does.
    expect(new Set(card.body.map((b: { type: string }) => b.type))).toEqual(new Set(["RichTextBlock"]));
    expect(card.body[0].inlines[0]).toMatchObject({ text: "[Shop] Nueva incidencia", weight: "Bolder", color: "Attention" });
    expect(card.body[1].inlines[0].text).toBe("TypeError: **bold** [link](https://evil.example.invalid) <at>everyone</at>");
    expect(card.actions).toEqual([
      { type: "Action.OpenUrl", title: "Abrir en Pulso", url: expect.stringContaining(`/#/apps/${created.id}/errors/`) },
    ]);
  });

  it("keeps notifications past the hourly limit as suppressed", async () => {
    await rule({ name: "Storm", kind: "new_issue", destinations: ["slack"] });
    await ingest(Array.from({ length: RULE_HOURLY_LIMIT + 3 }, (_, i) => error({ fingerprint: `fp-${i}` })));
    const rows = deliveries();
    expect(rows.filter((d) => d.status === "pending")).toHaveLength(RULE_HOURLY_LIMIT);
    expect(rows.filter((d) => d.status === "suppressed")).toHaveLength(3);
    await dispatch();
    expect(sent).toHaveLength(RULE_HOURLY_LIMIT);
  });
});

describe("when an issue rule last alerted", () => {
  const lastFired = async () => (await api(`/api/apps/${created.id}/alerts`)).body.rules[0].lastFiredAt;
  const rename = (id: string, body: Record<string, unknown>) =>
    api(`/api/apps/${created.id}/alerts/${id}`, { method: "PUT", body: { name: "Renamed", destinations: ["slack"], ...body } });

  it("moves with each new issue, but not with repeats or suppressed notifications", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack", "oncall"] });
    expect(await lastFired()).toBeNull();
    await ingest([error({ fingerprint: "a" })]);
    const first = fake.clock;
    expect(await lastFired()).toBe(first);
    fake.clock += 60_000;
    await ingest([error({ fingerprint: "a" })]);
    expect(await lastFired()).toBe(first);
    await ingest(Array.from({ length: RULE_HOURLY_LIMIT - 1 }, (_, i) => error({ fingerprint: `fp-${i}` })));
    const limit = fake.clock;
    expect(await lastFired()).toBe(limit);
    fake.clock += 60_000;
    await ingest([error({ fingerprint: "over the limit" })]);
    expect(await lastFired()).toBe(limit);
  });

  it("survives an edit and starts over when the rule watches something else", async () => {
    const { id } = (await rule({ name: "New", kind: "new_issue", destinations: ["slack"] })).body;
    await ingest([error()]);
    await rename(id, { kind: "new_issue" });
    expect(await lastFired()).toBe(fake.clock);
    // Otherwise the cooldown of threshold rules would hold back its first alert.
    await rename(id, { kind: "crash_free", threshold: 99 });
    expect(await lastFired()).toBeNull();
  });

  it("is filled in for rules that alerted before the server recorded it", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await ingest([error()]);
    db.exec("UPDATE alert_rules SET last_fired_at = NULL");
    createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid/", alertDestinations: destinations });
    expect(await lastFired()).toBe(fake.clock);
  });
});

describe("crash-free threshold", () => {
  /** Starts `total` sessions, `crashed` of them with a fatal error, in batches of at most 200 events. */
  const sessions = async (total: number, crashed: number) => {
    const events = Array.from({ length: total }, (_, i) => {
      const sessionId = `s-${shortId()}`;
      return i < crashed ? error({ sessionId, fingerprint: `crash-${i % 2}` }) : { kind: "session_start", sessionId };
    });
    for (let i = 0; i < events.length; i += 200) await ingest(events.slice(i, i + 200));
  };

  it("fires once below the threshold and notifies the recovery", async () => {
    const created_ = await rule({
      name: "Crash-free",
      kind: "crash_free",
      destinations: ["oncall"],
      threshold: 99,
      minSessions: 50,
    });
    const id = created_.body.id;

    // Too few sessions: no alert even at 90%.
    await sessions(20, 2);
    app.alerts.evaluate();
    expect(deliveries()).toHaveLength(0);

    await sessions(80, 3); // 100 sessions, 5 crashed: 95%
    app.alerts.evaluate();
    app.alerts.evaluate();
    expect(deliveries().map((d) => d.kind)).toEqual(["crash_free"]);
    const state = (await api(`/api/apps/${created.id}/alerts`)).body.rules[0];
    expect(state).toMatchObject({ id, state: "firing", lastValue: 95 });

    await dispatch();
    const email = sent[0] as Sent;
    expect(email.url).toBe("https://mail.example.invalid/emails");
    expect(email.headers.get("authorization")).toBe(`Bearer ${EMAIL_KEY}`);
    const body = JSON.parse(email.body);
    expect(body).toMatchObject({ to: ["oncall@example.invalid"], subject: "[Pulso] [Shop] Crash-free sessions below threshold" });
    expect(body.text).toContain("95% crash-free sessions (threshold 99%) over 100 sessions in the last 24 h");

    await sessions(500, 0); // 600 sessions, 5 crashed: 99.17%
    app.alerts.evaluate();
    expect(deliveries().map((d) => d.kind)).toEqual(["crash_free", "crash_free_recovered"]);

    // Dropping again within the cooldown does not alert again.
    await sessions(100, 40);
    app.alerts.evaluate();
    expect(deliveries()).toHaveLength(2);
    fake.clock += CRASH_FREE_COOLDOWN_MS;
    app.alerts.evaluate();
    expect(deliveries().map((d) => d.kind)).toEqual(["crash_free", "crash_free_recovered", "crash_free"]);
  });
});

describe("test notifications", () => {
  it("queues a test for a known destination, audits it and limits repeats", async () => {
    const res = await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "discord" } });
    expect(res.status).toBe(202);
    expect(
      (await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "https://x.example.invalid" } }))
        .status,
    ).toBe(400);
    for (let i = 1; i < TEST_LIMIT; i++)
      await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "discord" } });
    expect((await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "discord" } })).status).toBe(
      429,
    );
    await dispatch();
    expect(sent).toHaveLength(TEST_LIMIT);
    expect(JSON.parse((sent[0] as Sent).body).embeds[0].description).toBe("Las alertas de Pulso llegan a este destino.");

    const listed = (await api(`/api/apps/${created.id}/alerts`)).body.deliveries;
    expect(listed[0]).toMatchObject({ destination: "discord", kind: "test", status: "sent", ruleId: null });
    expect((await api("/api/audit?action=alert.test")).body.entries[0]).toMatchObject({ target: "discord", appId: created.id });
  });
});
