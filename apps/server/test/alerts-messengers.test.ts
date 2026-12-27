// Telegram and WhatsApp as alert destinations.

import { beforeEach, describe, expect, it } from "bun:test";
import { type Destination, type Notification, parseDestinations, render } from "../src/alerts.ts";
import { api, created, deliveries, dispatch, error, fake, ingest, reset, rule, type Sent, sent } from "./helpers/alerts.ts";

const BOT_TOKEN = "123456789:telegram-secret-token-000000";
const WHATSAPP_TOKEN = "EAA-whatsapp-secret-token";
const TELEGRAM = { id: "telegram", name: "Telegram", type: "telegram", botToken: BOT_TOKEN, chatId: "-1001234567890" };
const WHATSAPP = {
  id: "whatsapp",
  name: "WhatsApp",
  type: "whatsapp",
  phoneNumberId: "100000000000000",
  accessToken: WHATSAPP_TOKEN,
  to: "+15555550100",
};
const parseOne = (d: Record<string, unknown>) => parseDestinations(JSON.stringify([d]))[0] as Destination;
const last = () => sent.at(-1) as Sent;

beforeEach(() => reset([parseOne(TELEGRAM), parseOne({ ...WHATSAPP, locale: "es" })]));

const issue = (message: string): Notification => ({
  kind: "new_issue",
  app: { id: "a1", name: "Shop 🛒" },
  facts: { type: "Error", message, culprit: "pay (cart.ts:3)", release: "2.3.0" },
  url: "https://pulso.example.invalid/#/apps/a1/errors/i1",
  at: 0,
});
const bodyFor = (d: Record<string, unknown>, n: Notification) => JSON.parse(render(parseOne(d), n, "d1", 0).body);

describe("configuration", () => {
  it("accepts chat IDs, public names and topics in Telegram", () => {
    for (const chatId of [42, -1001234567890, "42", "-1001234567890", "@pulso_alerts"])
      expect(parseOne({ ...TELEGRAM, chatId, threadId: 7 })).toMatchObject({ chatId, threadId: 7 });
    for (const chatId of ["pulso_alerts", "@a/b", "", 1.5]) expect(() => parseOne({ ...TELEGRAM, chatId })).toThrow("0.chatId");
  });

  it("refuses tokens and IDs that would change the request's URL, without repeating them", () => {
    const bad = [
      { ...TELEGRAM, botToken: `${BOT_TOKEN}/../x` },
      { ...WHATSAPP, phoneNumberId: "1000000/../me" },
      { ...WHATSAPP, phoneNumberId: "+15555550100" },
      { ...WHATSAPP, to: "555 0100" },
      { ...WHATSAPP, template: "Pulso Alert" },
      { ...WHATSAPP, language: "english" },
    ];
    for (const d of bad) expect(() => parseOne(d)).toThrow(/^PULSO_ALERT_DESTINATIONS: 0\.\w+ must be/);
    expect(() => parseOne(bad[0] as Record<string, unknown>)).not.toThrow("telegram-secret");
  });

  it("never shows a token, chat or phone number in the API", async () => {
    const res = await api("/api/alerts/destinations");
    expect(res.body).toEqual([
      { id: "telegram", name: "Telegram", type: "telegram" },
      { id: "whatsapp", name: "WhatsApp", type: "whatsapp" },
    ]);
  });
});

describe("Telegram", () => {
  it("sends the alert to the bot's chat", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["telegram"] });
    await ingest([error()]);
    expect(await dispatch()).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(last().url).toBe(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`);
    const body = JSON.parse(last().body);
    expect(body).toMatchObject({ chat_id: "-1001234567890", link_preview_options: { is_disabled: true } });
    expect(body.text).toStartWith("[Shop] New issue\nTypeError: Cannot read properties");
    expect(body.text).toContain(`\n\nOpen in Pulso: https://pulso.example.invalid/#/apps/${created.id}/errors/`);
    expect(body.text).not.toContain("ana@example.com");
  });

  it("shows text from the app as code, so it cannot mention anyone, and only the title in bold", () => {
    const { text, entities, parse_mode } = bodyFor(TELEGRAM, issue("hi @everyone 😀 <b>x</b> /start"));
    const part = (type: string) => {
      const e = entities.find((x: { type: string }) => x.type === type);
      return text.slice(e.offset, e.offset + e.length);
    };
    expect(parse_mode).toBeUndefined();
    expect(part("bold")).toBe("[Shop 🛒] New issue");
    expect(part("pre")).toBe("Error: hi @everyone 😀 <b>x</b> /start\npay (cart.ts:3)\nRelease: 2.3.0");
  });

  it("stays under Telegram's limit and writes in the topic", () => {
    const body = bodyFor({ ...TELEGRAM, threadId: 7 }, issue("x".repeat(9_000)));
    expect(body.text.length).toBeLessThanOrEqual(4_096);
    expect(body.text).toEndWith("/errors/i1");
    expect(body.message_thread_id).toBe(7);
  });

  it("waits what Telegram asks for in the body of a 429", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["telegram"] });
    await ingest([error()]);
    fake.reply = 429;
    fake.json = { ok: false, error_code: 429, parameters: { retry_after: 600 } };
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(deliveries()[0]).toMatchObject({ last_error: "HTTP 429", next_attempt_at: fake.clock + 600_000 });
  });
});

describe("WhatsApp", () => {
  const parameters = (body: any) => body.template.components[0].parameters.map((p: { text: string }) => p.text) as string[];

  it("fills the approved template, in the language of the destination", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["whatsapp"] });
    await ingest([error()]);
    expect(await dispatch()).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(last().url).toMatch(/^https:\/\/graph\.facebook\.com\/v\d+\.0\/100000000000000\/messages$/);
    expect(last().headers.get("authorization")).toBe(`Bearer ${WHATSAPP_TOKEN}`);
    const body = JSON.parse(last().body);
    expect(body).toMatchObject({
      messaging_product: "whatsapp",
      to: "+15555550100",
      type: "template",
      template: { name: "pulso_alert", language: { code: "es" } },
    });
    const [title, details, url] = parameters(body);
    expect(title).toBe("[Shop] Nueva incidencia");
    expect(details).toMatch(/^TypeError: Cannot read .* · Versión: 2\.3\.0$/);
    expect(url).toStartWith(`https://pulso.example.invalid/#/apps/${created.id}/errors/`);
  });

  it("uses the template and language it is given", () => {
    const { template } = bodyFor({ ...WHATSAPP, template: "alerts_v2", language: "en_US" }, issue("x"));
    expect(template).toMatchObject({ name: "alerts_v2", language: { code: "en_US" } });
  });

  it("writes each variable in one line that fits in the message", () => {
    const texts = parameters(bodyFor(WHATSAPP, issue(`first\n\n\tsecond      third ${"x".repeat(2_000)}`)));
    expect(texts[1]).toStartWith("Error: first second third x");
    for (const text of texts) expect(text).not.toMatch(/[\n\t]| {2}/);
    expect(texts.join("").length).toBeLessThanOrEqual(900);
  });

  it("shows Meta's code, and never its message", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["whatsapp"] });
    await ingest([error()]);
    fake.reply = 400;
    fake.json = { error: { message: "Template name does not exist for +15555550100", code: 132001 } };
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 1 });
    expect(deliveries()[0]?.last_error).toBe("HTTP 400 (132001)");
  });

  it("tries again when a limit comes as a 400, and makes the rest of the queue wait", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["whatsapp"] });
    await ingest([error(), error({ fingerprint: "other" })]);
    fake.reply = 400;
    fake.json = { error: { code: 131056 } };
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    fake.reply = 200;
    fake.json = null;
    fake.clock += 60_000;
    expect(await dispatch()).toEqual({ sent: 2, retry: 0, failed: 0 });
  });

  it("does not trip over an answer that is not what Meta documents", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["whatsapp"] });
    await ingest([error()]);
    fake.reply = 502;
    fake.json = "<html>";
    expect(await dispatch()).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(deliveries()[0]?.last_error).toBe("HTTP 502");
  });
});
