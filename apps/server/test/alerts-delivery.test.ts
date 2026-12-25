import { beforeEach, describe, expect, it } from "bun:test";
import {
  describe as describeNotification,
  type Destination,
  DESTINATION_PAUSE_MS,
  MAX_RETRY_AFTER_MS,
  type Notification,
  parseDestinations,
  render,
  RETRY_DELAYS_MS,
  retryAfterMs,
} from "../src/alerts.ts";
import {
  api,
  created,
  deliveries,
  destinations,
  DISCORD,
  dispatch,
  EMAIL_KEY,
  error,
  fake,
  ingest,
  reset,
  restartWithoutDestinations,
  rule,
  SECRET,
  sent,
  type Sent,
  SLACK,
  TEAMS,
} from "./helpers/alerts.ts";

beforeEach(reset);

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
    fake.reply = 503;
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(deliveries()[0]).toMatchObject({ status: "pending", attempts: 1, last_error: "HTTP 503" });
    expect(deliveries()[0]?.next_attempt_at).toBe(fake.clock + (RETRY_DELAYS_MS[0] as number));
    // Not due yet.
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 0 });

    fake.reply = "throw";
    for (const delay of RETRY_DELAYS_MS) {
      fake.clock += delay;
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
    fake.reply = 404;
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 2 });

    await ingest([error({ fingerprint: "second" })]);
    fake.reply = 429;
    expect(await dispatch()).toEqual({ sent: 0, retry: 2, failed: 0 });
    fake.reply = 200;
    fake.clock += RETRY_DELAYS_MS[0] as number;
    expect(await dispatch()).toEqual({ sent: 2, retry: 0, failed: 0 });
  });

  const queue = (n: number) => ingest(Array.from({ length: n }, (_, i) => error({ fingerprint: `q-${i}` })));

  it("stops at the first 429 and waits as long as the channel asks, without using up attempts", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack", "ops-hook"] });
    await queue(3);
    const start = fake.clock;
    fake.reply = 429;
    fake.retryAfter = "300";
    // One request per destination, not three.
    expect(await dispatch()).toEqual({ sent: 0, retry: 2, failed: 0 });
    expect(sent).toHaveLength(2);
    expect(deliveries().every((d) => d.next_attempt_at === start + 300_000)).toBe(true);
    expect(
      deliveries()
        .map((d) => d.attempts)
        .sort(),
    ).toEqual([0, 0, 0, 0, 1, 1]);

    fake.reply = 200;
    fake.clock = start + 299_999;
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 0 });
    fake.clock = start + 300_000;
    expect(await dispatch()).toEqual({ sent: 6, retry: 0, failed: 0 });
  });

  it("does not let a destination that is down hold up the others", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["slack"] });
    await queue(3);
    fake.reply = "throw";
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    fake.reply = 200;
    await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "discord" } });
    expect(await dispatch()).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect((sent.at(-1) as Sent).url).toStartWith(DISCORD);
    fake.clock += DESTINATION_PAUSE_MS;
    expect(await dispatch()).toEqual({ sent: 3, retry: 0, failed: 0 });
  });

  it("retries an email that the API is still working on, but not a conflict elsewhere", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["oncall", "slack"] });
    await ingest([error()]);
    fake.reply = 409;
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
    restartWithoutDestinations();
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 1 });
    expect(deliveries()[0]?.last_error).toBe("destination not configured");
    expect(sent).toHaveLength(0);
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
