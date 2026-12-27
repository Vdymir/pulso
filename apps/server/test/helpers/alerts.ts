import { Effect } from "effect";
import { type Destination, parseDestinations } from "../../src/alerts.ts";
import { createApp } from "../../src/app.ts";
import { openDb } from "../../src/db.ts";
import { nowMillis, shortId } from "../../src/util.ts";

export const ADMIN = "adm_test";
export const SECRET = "whsec_0123456789abcdef";
export const SLACK = "https://hooks.slack.com/services/T000/B000/slack-secret-path";
export const TEAMS =
  "https://default0123.d1.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/08/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=teams-secret-signature";
export const DISCORD = "https://discord.com/api/webhooks/123/discord-secret-token";
export const EMAIL_KEY = "re_email_api_key_secret";

export const destinations: Destination[] = parseDestinations(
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

export type Sent = { url: string; method: string; headers: Headers; body: string; redirect: string | undefined };
export const fake: {
  /** Status the mock destination answers, or "throw" for a network error. */
  reply: number | "throw";
  /** Statuses for the next requests, before `reply`. */
  first: number[];
  /** Retry-After header of the answer, if any. */
  retryAfter: string | null;
  /** JSON of the answer, if any. */
  json: unknown;
  clock: number;
} = { reply: 200, first: [], retryAfter: null, json: null, clock: 0 };
export let sent: Sent[];
export let app: ReturnType<typeof createApp>;
export let db: ReturnType<typeof openDb>;
export let created: { id: string; publicKey: string };

const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(String(input), init);
  sent.push({
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: await request.text(),
    redirect: init?.redirect ?? request.redirect,
  });
  if (fake.reply === "throw") throw new TypeError("connection refused");
  return new Response(fake.json === null ? null : JSON.stringify(fake.json), {
    status: fake.first.shift() ?? fake.reply,
    headers: fake.retryAfter === null ? {} : { "retry-after": fake.retryAfter },
  });
};

export const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

export const ingest = (events: Record<string, unknown>[]) =>
  app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: `e-${shortId()}`, ts: nowMillis(), ...e })) }),
  });

export const error = (overrides: Record<string, unknown> = {}) => ({
  kind: "error",
  type: "TypeError",
  message: "Cannot read properties of undefined (reading 'id') for ana@example.com",
  fatal: true,
  fingerprint: "checkout-crash",
  ctx: { appVersion: "2.3.0", platform: "ios" },
  ...overrides,
});

export const rule = (body: Record<string, unknown>) => api(`/api/apps/${created.id}/alerts`, { method: "POST", body });
export const deliveries = () =>
  db.prepare("SELECT * FROM alert_deliveries ORDER BY created_at, rowid").all() as {
    destination: string;
    kind: string;
    status: string;
    attempts: number;
    next_attempt_at: number | null;
    last_error: string | null;
    dedup_key: string;
  }[];
export const dispatch = () => Effect.runPromise(app.alerts.dispatch());

/** The same database behind a server with no destinations configured. */
export const restartWithoutDestinations = () => {
  app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => fake.clock,
    alertFetch: mockFetch,
  });
};

/** Starts every test from an empty server. */
export const reset = async (alertDestinations = destinations) => {
  sent = [];
  fake.reply = 200;
  fake.first = [];
  fake.retryAfter = null;
  fake.json = null;
  fake.clock = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid/",
    now: () => fake.clock,
    alertDestinations,
    alertFetch: mockFetch,
  });
  created = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body;
};
