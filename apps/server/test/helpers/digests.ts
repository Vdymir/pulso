import { Effect } from "effect";
import { parseDestinations } from "../../src/alerts.ts";
import { createApp } from "../../src/app.ts";
import { openDb } from "../../src/db.ts";
import type { Schedule } from "../../src/digests.ts";
import { shortId } from "../../src/util.ts";

const ADMIN = "adm_test";
export const SECRET = "whsec_0123456789abcdef";
export const HOUR = 3_600_000;
const destinations = parseDestinations(
  JSON.stringify([
    { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso", secret: SECRET },
    { id: "slack", name: "Slack", type: "slack", url: "https://hooks.slack.com/services/T000/B000/secret-path", locale: "es" },
    { id: "discord", name: "Discord", type: "discord", url: "https://discord.com/api/webhooks/1/x" },
    {
      id: "mail",
      name: "Mail",
      type: "email",
      endpoint: "https://mail.example.invalid/emails",
      apiKey: "re_secret_key",
      from: "Pulso <alerts@example.invalid>",
      to: ["team@example.invalid"],
    },
  ]),
);

/** The server clock, which tests move. */
export const fake = { clock: 0 };
export let sent: { url: string; headers: Headers; body: string }[];
export let app: ReturnType<typeof createApp>;
export let db: ReturnType<typeof openDb>;
export let appId: string;

const start = (database: ReturnType<typeof openDb>) =>
  createApp(database, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => fake.clock,
    alertDestinations: destinations,
    alertFetch: async (input, init) => {
      const request = new Request(String(input), init);
      sent.push({ url: request.url, headers: request.headers, body: await request.text() });
      return new Response(null, { status: 200 });
    },
  });

export const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};
export const dispatch = () => Effect.runPromise(app.alerts.dispatch(100));

export const utc = (iso: string) => Date.parse(iso);
export const daily = (timeZone: string, hour = 9): Schedule => ({ frequency: "daily", weekday: null, hour, timeZone });
export const digest = (body: Record<string, unknown> = {}) =>
  api(`/api/apps/${appId}/digests`, {
    method: "POST",
    body: { name: "Team", destinations: ["hook"], frequency: "daily", hour: 9, ...body },
  });
export const rows = () =>
  db.prepare("SELECT * FROM alert_deliveries ORDER BY created_at, rowid").all() as {
    app_id: string;
    digest_id: string | null;
    destination: string;
    kind: string;
    status: string;
    dedup_key: string;
    payload: string;
  }[];
export const facts = (row = 0) => JSON.parse(rows()[row]?.payload ?? "{}").facts;

// ───────── Data ─────────

export const session = (ts: number, user: string, crashed = false) =>
  db
    .prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen, crashed) VALUES (?, ?, ?, ?, ?, ?)")
    .run(appId, shortId(), user, ts, ts, crashed ? 1 : 0);
export const event = (ts: number, name: string, user = "ana@example.com", kind = "track") =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(shortId(), appId, kind, name, ts, ts, user);
export const issue = (ts: number, type: string, message: string, users: (string | null)[]) => {
  const id = shortId();
  db.prepare(
    "INSERT INTO issues (id, app_id, fingerprint, type, message, culprit, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 'secretFile', ?, ?)",
  ).run(id, appId, id, type, message, ts, ts);
  for (const user of users)
    db.prepare(
      "INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, user_key) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)",
    ).run(shortId(), appId, id, ts, type, message, user);
};
export const purchase = (ts: number, price: number, environment = "PRODUCTION") =>
  db
    .prepare(
      "INSERT INTO revenue_events (id, app_id, type, price_usd, ts, environment, raw, received_at) VALUES (?, ?, 'RENEWAL', ?, ?, ?, '{}', ?)",
    )
    .run(shortId(), appId, price, ts, environment, ts);
export const createdAt = (ts: number) => db.prepare("UPDATE apps SET created_at = ? WHERE id = ?").run(ts, appId);

/** Opens the database file again, as a restarted server does. */
export const restart = (path: string) => {
  db = openDb(path);
  app = start(db);
};

export const setup = async (database = openDb(":memory:")) => {
  db = database;
  app = start(db);
  appId = (await api("/api/apps", { method: "POST", body: { name: "Shop" } })).body.id;
};

/** Starts every test from an empty server. */
export const reset = async () => {
  sent = [];
  fake.clock = utc("2026-06-10T12:00:00Z");
  await setup();
};
