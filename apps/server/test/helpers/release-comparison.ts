import { expect } from "bun:test";
import { createApp } from "../../src/app.ts";
import { type DB, openDb } from "../../src/db.ts";
import { nowMillis, shortId } from "../../src/util.ts";

export const ADMIN = "adm_test";
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export let app: ReturnType<typeof createApp>;
export let db: DB;
export let created: { id: string; publicKey: string };
/** Read once per test, so nothing moves while it runs. */
export let now: number;

export const api = async (path: string, init: { body?: unknown; method?: string; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
};

export const reset = async () => {
  now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid", now: () => now });
  created = (await api("/api/apps", { body: { name: "Shop" } })).body;
};

export type Event = Record<string, unknown>;
export const ingest = async (events: Event[]) => {
  for (let i = 0; i < events.length; i += 200) {
    const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
      method: "POST",
      body: JSON.stringify({ events: events.slice(i, i + 200).map((e) => ({ id: `e-${shortId()}`, ...e })) }),
    });
    expect(await res.json()).toMatchObject({ rejected: 0 });
  }
};

/** People of one release. `at` is how many hours ago each one opened the app. */
export const people = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
export const ctx = (appVersion: string, extra: Record<string, string> = {}) => ({ platform: "ios", appVersion, ...extra });
export const session = (user: string, at: number, context: object) => ({
  kind: "session_start",
  userId: user,
  sessionId: `s-${user}-${at}`,
  ts: now - at * HOUR,
  ctx: context,
});
/** Something a person did in the session that they started `opened` hours ago. */
export const during = (user: string, opened: number, context: object, event: Event) => ({
  userId: user,
  sessionId: `s-${user}-${opened}`,
  ts: now - opened * HOUR + 60_000,
  ctx: context,
  ...event,
});
export const track = (name: string, props?: object) => ({ kind: "track", name, ...(props ? { props } : {}) });
export const error = (fatal: boolean) => ({ kind: "error", type: "TypeError", message: "x", fatal, fingerprint: "x" });
export const perf = (name: string, value: number, attrs: object = {}) => ({ kind: "perf", name, unit: "ms", value, attrs });

export const V1 = { appVersion: "1.0.0" };
export const V2 = { appVersion: "2.0.0" };
export const compare = async (body: Record<string, unknown> = {}) => {
  const res = await api(`/api/apps/${created.id}/release-comparison`, {
    body: { platform: "ios", baseline: V1, candidate: V2, window: { mode: "concurrent", days: 20 }, ...body },
  });
  expect(res).toMatchObject({ status: 200 });
  return res.body;
};

export const purchase = (user: string | null, at: number, extra: Record<string, unknown> = {}) => {
  const row = {
    id: shortId(),
    app_id: created.id,
    type: "INITIAL_PURCHASE",
    user_key: user,
    price_usd: 9.99,
    store: "APP_STORE",
    environment: "PRODUCTION",
    ts: now - at * HOUR,
    raw: "{}",
    received_at: now,
    ...extra,
  };
  db.prepare(
    `INSERT INTO revenue_events (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
  ).run(...(Object.values(row) as (string | number | null)[]));
};
