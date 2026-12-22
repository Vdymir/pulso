import { Effect } from "effect";
import { beforeEach, describe, expect, it } from "bun:test";
import {
  CRASH_FREE_COOLDOWN_MS,
  describe as describeNotification,
  type Destination,
  type Notification,
  parseDestinations,
  render,
  DESTINATION_PAUSE_MS,
  MAX_RETRY_AFTER_MS,
  RETRY_DELAYS_MS,
  retryAfterMs,
  RULE_HOURLY_LIMIT,
  signature,
  TEST_LIMIT,
} from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
const SECRET = "whsec_0123456789abcdef";
const SLACK = "https://hooks.slack.com/services/T000/B000/slack-secret-path";
const TEAMS =
  "https://default0123.d1.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/08/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=teams-secret-signature";
const DISCORD = "https://discord.com/api/webhooks/123/discord-secret-token";
const EMAIL_KEY = "re_email_api_key_secret";

const destinations: Destination[] = parseDestinations(
  JSON.stringify([
    { id: "ops-hook", name: "Ops webhook", type: "webhook", url: "https://hooks.example.invalid/pulso", secret: SECRET },
    { id: "slack", name: "Slack #alerts", type: "slack", url: SLACK },
    { id: "teams", name: "Teams alerts", type: "teams", url: TEAMS, locale: "es" },
    { id: "discord", name: "Discord", type: "discord", url: DISCORD, locale: "es" },
    {
      id: "oncall",
      name: "On-call email",
      type: "email",
      endpoint: "https://mail.example.invalid/emails",
      apiKey: EMAIL_KEY,
      from: "Pulso <alerts@example.invalid>",
      to: ["oncall@example.invalid"],
    },
  ]),
);

type Sent = { url: string; method: string; headers: Headers; body: string; redirect: string | undefined };
let sent: Sent[];
/** Status the mock destination answers, or "throw" for a network error. */
let reply: number | "throw";
/** Retry-After header of the answer, if any. */
let retryAfter: string | null;
let clock: number;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDb>;
let created: { id: string; publicKey: string };

const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(String(input), init);
  sent.push({
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: await request.text(),
    redirect: init?.redirect ?? request.redirect,
  });
  if (reply === "throw") throw new TypeError("connection refused");
  return new Response(null, { status: reply, headers: retryAfter === null ? {} : { "retry-after": retryAfter } });
};

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

const ingest = (events: Record<string, unknown>[]) =>
  app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: `e-${shortId()}`, ts: nowMillis(), ...e })) }),
  });

const error = (overrides: Record<string, unknown> = {}) => ({
  kind: "error",
  type: "TypeError",
  message: "Cannot read properties of undefined (reading 'id') for ana@example.com",
  fatal: true,
  fingerprint: "checkout-crash",
  ctx: { appVersion: "2.3.0", platform: "ios" },
  ...overrides,
});

const rule = (body: Record<string, unknown>) => api(`/api/apps/${created.id}/alerts`, { method: "POST", body });
const deliveries = () =>
  db.prepare("SELECT * FROM alert_deliveries ORDER BY created_at, rowid").all() as {
    destination: string;
    kind: string;
    status: string;
    attempts: number;
    next_attempt_at: number | null;
    last_error: string | null;
    dedup_key: string;
  }[];
const dispatch = () => Effect.runPromise(app.alerts.dispatch());

beforeEach(async () => {
  sent = [];
  reply = 200;
  retryAfter = null;
  clock = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid/",
    now: () => clock,
    alertDestinations: destinations,
    alertFetch: mockFetch,
  });
  created = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body;
});

describe("destination configuration", () => {
  it("accepts only HTTPS URLs on the expected hosts", () => {
    const one = (d: Record<string, unknown>) => () => parseDestinations(JSON.stringify([{ id: "x", name: "X", ...d }]));
    expect(one({ type: "webhook", url: "http://hooks.example.invalid/a" })).toThrow("must use https://");
    expect(one({ type: "slack", url: "https://evil.example.invalid/services/x" })).toThrow("hooks.slack.com");
    for (const url of [
      "https://contoso.webhook.office.com/webhookb2/x/IncomingWebhook/y/z",
      "https://prod-01.westus.logic.azure.com/workflows/x/triggers/manual/paths/invoke?sig=x",
      "https://api.powerplatform.com.evil.example.invalid/workflows/x",
      "https://evilapi.powerplatform.com/workflows/x",
      "https://default0.environment.api.powerplatform.com/somewhere/else",
    ])
      expect(one({ type: "teams", url })).toThrow("must be the URL of a Teams Workflows webhook");
    const gov = "https://default0.environment.api.gov.powerplatform.microsoft.us/powerautomate/automations/direct/workflows/x";
    expect(one({ type: "teams", url: gov })()).toHaveLength(1);
    for (const url of [
      "https://ptb.discord.com/api/webhooks/1/x",
      "https://canary.discord.com/api/webhooks/1/x",
      "https://discordapp.com/api/v10/webhooks/1/x",
    ])
      expect(one({ type: "discord", url })()).toHaveLength(1);
    expect(one({ type: "discord", url: "https://discord.com.evil.example.invalid/api/webhooks/1/x" })).toThrow();
    expect(one({ type: "slack", url: "https://hooks.slack-gov.com/services/T/B/x" })()).toHaveLength(1);
    expect(one({ type: "discord", url: "https://discord.com/channels/1" })).toThrow("discord.com/api/webhooks");
    expect(one({ type: "email", endpoint: "https://m.example.invalid", apiKey: "k", from: "a@b.co", to: ["nope"] })).toThrow();
    expect(one({ type: "sms", url: "https://x.example.invalid" })).toThrow();
    expect(parseDestinations(undefined)).toEqual([]);
    expect(parseDestinations("  ")).toEqual([]);
  });

  it("never repeats a secret in configuration errors", () => {
    const bad = JSON.stringify([
      { id: "x", name: "X", type: "webhook", url: "https://ok.example.invalid", secret: "short-secret" },
    ]);
    let message = "";
    try {
      parseDestinations(bad);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("0.secret");
    expect(message).not.toContain("short-secret");
    expect(() => parseDestinations("{not json")).toThrow("not valid JSON");
    const dup = { id: "a", name: "A", type: "slack", url: SLACK };
    expect(() => parseDestinations(JSON.stringify([dup, dup]))).toThrow('duplicate id "a"');
  });

  it("shows only the ID, name and type of each destination", async () => {
    const res = await api("/api/alerts/destinations");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: "ops-hook", name: "Ops webhook", type: "webhook" },
      { id: "slack", name: "Slack #alerts", type: "slack" },
      { id: "teams", name: "Teams alerts", type: "teams" },
      { id: "discord", name: "Discord", type: "discord" },
      { id: "oncall", name: "On-call email", type: "email" },
    ]);
    const all = JSON.stringify((await api(`/api/apps/${created.id}/alerts`)).body);
    for (const secret of [
      SECRET,
      SLACK,
      TEAMS,
      "teams-secret-signature",
      DISCORD,
      EMAIL_KEY,
      "oncall@example.invalid",
      "hooks.example.invalid",
    ])
      expect(all).not.toContain(secret);
  });
});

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
    reply = 202;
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
    const first = clock;
    expect(await lastFired()).toBe(first);
    clock += 60_000;
    await ingest([error({ fingerprint: "a" })]);
    expect(await lastFired()).toBe(first);
    await ingest(Array.from({ length: RULE_HOURLY_LIMIT - 1 }, (_, i) => error({ fingerprint: `fp-${i}` })));
    const limit = clock;
    expect(await lastFired()).toBe(limit);
    clock += 60_000;
    await ingest([error({ fingerprint: "over the limit" })]);
    expect(await lastFired()).toBe(limit);
  });

  it("survives an edit and starts over when the rule watches something else", async () => {
    const { id } = (await rule({ name: "New", kind: "new_issue", destinations: ["slack"] })).body;
    await ingest([error()]);
    await rename(id, { kind: "new_issue" });
    expect(await lastFired()).toBe(clock);
    // Otherwise the cooldown of threshold rules would hold back its first alert.
    await rename(id, { kind: "crash_free", threshold: 99 });
    expect(await lastFired()).toBeNull();
  });

  it("is filled in for rules that alerted before the server recorded it", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await ingest([error()]);
    db.exec("UPDATE alert_rules SET last_fired_at = NULL");
    createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid/", alertDestinations: destinations });
    expect(await lastFired()).toBe(clock);
  });
});

describe("numbers in the text", () => {
  const texts = (n: Pick<Notification, "kind" | "facts">) =>
    (["en", "es"] as const).map(
      (locale) => describeNotification({ app: { id: "a", name: "Shop" }, url: "", at: 0, ...n } as Notification, locale).lines[0],
    );

  it("follow the language of the destination", () => {
    expect(texts({ kind: "crash_free", facts: { rate: 97.52, threshold: 99.5, sessions: 12345, windowHours: 24 } })).toEqual([
      "97.52% crash-free sessions (threshold 99.5%) over 12345 sessions in the last 24 h",
      "97,52\u00a0% de sesiones sin crashes (umbral 99,5\u00a0%) en 12.345 sesiones de las últimas 24 h",
    ]);
    const revenue = { metric: "revenue", threshold: 20.5, windowHours: 24, value: 955.54 };
    expect(texts({ kind: "metric", facts: { ...revenue, condition: "below" } })).toEqual([
      "Net revenue (USD) in the last 24 h: 955.54 (alerts below 20.5)",
      "Ingresos netos (USD) en las últimas 24 h: 955,54 (avisa por debajo de 20,5)",
    ]);
    expect(texts({ kind: "metric", facts: { ...revenue, condition: "drops", baseline: 1200.5, change: -20.4 } })[1]).toBe(
      "Ingresos netos (USD) en las últimas 24 h: 955,54, bajan un 20,4\u00a0% desde 1200,5 una semana antes (avisa al bajar un 20,5\u00a0%)",
    );
  });

  it("follow it in digests too, with changes of a rate in points", () => {
    const facts = {
      digestId: "d",
      frequency: "weekly",
      timeZone: "UTC",
      from: "2026-06-03",
      to: "2026-06-09",
      test: false,
      activeUsers: { value: 12_576, previous: 12_755, change: -1.4 },
      sessions: { value: 1310, previous: null, change: null },
      crashFreeSessions: { value: 99.93, previous: 99.86, change: 0.07 },
      newIssues: { value: 1, previous: 0, change: null },
      topIssues: [],
      topEvents: [],
    } as const;
    const lines = (locale: "en" | "es") =>
      describeNotification(
        { kind: "digest", app: { id: "a", name: "Shop" }, url: "", at: 0, facts: { ...facts } } as never,
        locale,
      )
        .lines.slice(2)
        .join("\n");
    expect(lines("en")).toBe(
      "Active users: 12576 (-1.4% from 12755)\nSessions: 1310 (no earlier data)\nCrash-free sessions: 99.93% (+0.07 points from 99.86%)\nNew issues: 1 (before: 0)",
    );
    expect(lines("es")).toBe(
      "Usuarios activos: 12.576 (-1,4\u00a0% desde 12.755)\nSesiones: 1310 (sin datos anteriores)\nSesiones sin crashes: 99,93\u00a0% (+0,07 puntos desde 99,86\u00a0%)\nNuevas incidencias: 1 (antes: 0)",
    );
  });
});

describe("delivery retries", () => {
  it("retries server errors with backoff and gives up after the last delay", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await ingest([error()]);
    reply = 503;
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(deliveries()[0]).toMatchObject({ status: "pending", attempts: 1, last_error: "HTTP 503" });
    expect(deliveries()[0]?.next_attempt_at).toBe(clock + (RETRY_DELAYS_MS[0] as number));
    // Not due yet.
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 0 });

    reply = "throw";
    for (const delay of RETRY_DELAYS_MS) {
      clock += delay;
      await dispatch();
    }
    const row = deliveries()[0];
    expect(row).toMatchObject({ status: "failed", attempts: RETRY_DELAYS_MS.length + 1, last_error: "network error" });
    expect(sent).toHaveLength(RETRY_DELAYS_MS.length + 1);
    for (const s of sent) expect(s.url).toBe(SLACK);

    const failed = (await api("/api/audit?action=alert.failed")).body.entries;
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ actor: null, target: "slack", details: { kind: "new_issue", error: "network error" } });
    expect(JSON.stringify(failed)).not.toContain("hooks.slack.com");
  });

  it("does not retry answers that will not change, and succeeds after a transient error", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack", "ops-hook"] });
    await ingest([error()]);
    reply = 404;
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 2 });

    await ingest([error({ fingerprint: "second" })]);
    reply = 429;
    expect(await dispatch()).toEqual({ sent: 0, retry: 2, failed: 0 });
    reply = 200;
    clock += RETRY_DELAYS_MS[0] as number;
    expect(await dispatch()).toEqual({ sent: 2, retry: 0, failed: 0 });
  });

  const queue = (n: number) => ingest(Array.from({ length: n }, (_, i) => error({ fingerprint: `q-${i}` })));

  it("stops at the first 429 and waits as long as the channel asks, without using up attempts", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack", "ops-hook"] });
    await queue(3);
    const start = clock;
    reply = 429;
    retryAfter = "300";
    // One request per destination, not three.
    expect(await dispatch()).toEqual({ sent: 0, retry: 2, failed: 0 });
    expect(sent).toHaveLength(2);
    expect(deliveries().every((d) => d.next_attempt_at === start + 300_000)).toBe(true);
    expect(
      deliveries()
        .map((d) => d.attempts)
        .sort(),
    ).toEqual([0, 0, 0, 0, 1, 1]);

    reply = 200;
    clock = start + 299_999;
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 0 });
    clock = start + 300_000;
    expect(await dispatch()).toEqual({ sent: 6, retry: 0, failed: 0 });
  });

  it("does not let a destination that is down hold up the others", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await queue(3);
    reply = "throw";
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    reply = 200;
    await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "discord" } });
    expect(await dispatch()).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect((sent.at(-1) as Sent).url).toStartWith(DISCORD);
    clock += DESTINATION_PAUSE_MS;
    expect(await dispatch()).toEqual({ sent: 3, retry: 0, failed: 0 });
  });

  it("retries an email that the API is still working on, but not a conflict elsewhere", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["oncall", "slack"] });
    await ingest([error()]);
    reply = 409;
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 1 });
    expect(deliveries().find((d) => d.destination === "oncall")).toMatchObject({ status: "pending", last_error: "HTTP 409" });
  });

  it("reads Retry-After in seconds or as a date, within reason", () => {
    const at = Date.parse("2026-01-01T00:00:00Z");
    expect(retryAfterMs("65", at)).toBe(65_000);
    expect(retryAfterMs("0.5", at)).toBe(500);
    expect(retryAfterMs("Thu, 01 Jan 2026 00:02:00 GMT", at)).toBe(120_000);
    expect(retryAfterMs("Wed, 31 Dec 2025 00:00:00 GMT", at)).toBe(0);
    expect(retryAfterMs("999999999", at)).toBe(MAX_RETRY_AFTER_MS);
    for (const odd of [undefined, "", "soon", "-5"]) expect(retryAfterMs(odd, at)).toBe(0);
  });

  it("fails deliveries whose destination was removed from the configuration", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await ingest([error()]);
    app = createApp(db, {
      adminToken: ADMIN,
      publicUrl: "https://pulso.example.invalid",
      now: () => clock,
      alertFetch: mockFetch,
    });
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 1 });
    expect(deliveries()[0]?.last_error).toBe("destination not configured");
    expect(sent).toHaveLength(0);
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
    clock += CRASH_FREE_COOLDOWN_MS;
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

describe("rendering", () => {
  const n: Notification = {
    kind: "new_issue",
    app: { id: "a1", name: "Shop <b>" },
    facts: { type: "Error", message: "<!channel> @everyone [x](https://evil.example.invalid)", culprit: null, release: null },
    url: "https://pulso.example.invalid/#/apps/a1/errors/i1",
    at: 0,
  };

  it("escapes Slack and Discord markup from app-controlled text", () => {
    const slack = JSON.parse(render(destinations[1] as Destination, n, "d1", 0).body);
    expect(JSON.stringify(slack)).not.toContain("<!channel>");
    expect(slack.blocks[1].text.text).toContain("&lt;!channel&gt;");
    const discord = JSON.parse(render(destinations[3] as Destination, n, "d1", 0).body);
    expect(discord.embeds[0].description).toContain("\\@everyone \\[x\\]\\(https://evil.example.invalid\\)");
    expect(discord.allowed_mentions).toEqual({ parse: [] });
  });

  const issue = (message: string, over: Partial<Notification> = {}) =>
    ({ ...n, app: { id: "a1", name: "Shop" }, facts: { ...n.facts, message }, ...over }) as Notification;
  const bodyFor = (id: string, notification: Notification) =>
    JSON.parse(render(destinations.find((d) => d.id === id) as Destination, notification, "d1", 0).body);

  it("says what happened in the text Slack shows on phones, and links nothing but the dashboard", () => {
    const slack = bodyFor("slack", issue("failed <b>"));
    expect(slack.text).toBe("[Shop] New issue\nError: failed &lt;b&gt;");
    expect(slack.blocks[1].text).toMatchObject({ type: "mrkdwn", verbatim: true });
  });

  it("never cuts a Slack entity or a Discord escape in half", () => {
    const text = (id: string, message: string) => {
      const body = bodyFor(id, issue(message));
      return (id === "slack" ? body.blocks[1].text.text : body.embeds[0].description) as string;
    };
    // Try every alignment of the cut.
    for (let i = 0; i < 6; i++) {
      const slack = text("slack", "x".repeat(i) + "&".repeat(3_000));
      expect(slack.length).toBeLessThanOrEqual(3_000);
      expect(slack).toEndWith("&amp;");
      const discord = text("discord", "x".repeat(i) + "*".repeat(5_000));
      expect(discord.length).toBeLessThanOrEqual(4_096);
      expect(discord).toEndWith("\\*");
    }
  });

  it("sends valid Unicode even when an app cuts an emoji in half", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await ingest([error({ message: `${"x".repeat(299)}😀` })]);
    expect(JSON.parse((deliveries()[0] as unknown as { payload: string }).payload).facts.message).toBe("x".repeat(299));
    for (const d of destinations)
      // JSON.stringify writes half an emoji as an escape such as \\ud83d.
      expect(render(d, issue("broken \ud83d"), "d1", 0).body).not.toMatch(/\\ud[89a-f]/i);
  });

  it("asks Discord to confirm the message, and keeps the rest of the webhook URL", () => {
    const [d] = parseDestinations(JSON.stringify([{ id: "t", name: "T", type: "discord", url: `${DISCORD}?thread_id=42` }]));
    expect(render(d as Destination, n, "d1", 0).url).toBe(`${DISCORD}?thread_id=42&wait=true`);
  });

  it("writes the link as text in Discord when it is not a public URL", () => {
    expect(bodyFor("discord", n).embeds[0].url).toBe(n.url);
    for (const url of ["http://localhost:4318/#/apps/a1/overview", "pulso/#/apps/a1/overview"]) {
      const embed = bodyFor("discord", issue("failed", { url })).embeds[0];
      expect(embed.url).toBeUndefined();
      expect(embed.description).toEndWith(`Abrir en Pulso: ${url}`);
    }
  });

  it("gives each line of a message its own paragraph in Teams", () => {
    const card = bodyFor("teams", issue("first\n\n  second")).attachments[0].content;
    expect(card.body.slice(1).map((b: any) => b.inlines[0].text)).toEqual(["Error: first", "second"]);
  });

  it("omits the signature header when the webhook has no secret", () => {
    const plain = parseDestinations(JSON.stringify([{ id: "h", name: "H", type: "webhook", url: "https://h.example.invalid" }]));
    const request = render(plain[0] as Destination, n, "d1", 5);
    expect(request.headers["x-pulso-signature"]).toBeUndefined();
    expect(request.headers["x-pulso-timestamp"]).toBe("5");
  });
});
