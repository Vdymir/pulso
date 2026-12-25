import { expect } from "bun:test";
import { createApp } from "../../src/app.ts";
import { type DB, openDb } from "../../src/db.ts";
import { nowMillis, shortId } from "../../src/util.ts";

export const ADMIN = "adm_test";
export const DAY = 86_400_000;
export let app: ReturnType<typeof createApp>;
export let db: DB;
export let created: { id: string; publicKey: string };

export const api = async (path: string, bearer = ADMIN) => {
  const res = await app.request(path, { headers: { authorization: `Bearer ${bearer}` } });
  return { status: res.status, body: (await res.json()) as any };
};
export const report = (query: string) => api(`/api/apps/${created.id}/attribution?${query}`);
export const conversion = (query: string, appId = created.id) => api(`/api/apps/${appId}/attribution/conversion?${query}`);
export const ingest = async (events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: shortId(), ts: nowMillis(), ...e })) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { accepted: number; rejected: number };
};
export const open = (session: string, anonymousId: string, props: Record<string, unknown>, ts = nowMillis()) => ({
  kind: "track",
  name: "campaign_open",
  sessionId: session,
  anonymousId,
  ts,
  props,
});
export const visit = (session: string, anonymousId: string, ts = nowMillis(), name = "home") => ({
  kind: "screen",
  name,
  sessionId: session,
  anonymousId,
  ts,
});

/** Starts every test from an empty server. */
export const reset = async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Attribution" }),
  });
  created = (await res.json()) as typeof created;
};
