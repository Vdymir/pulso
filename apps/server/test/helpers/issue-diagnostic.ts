import { expect } from "bun:test";
import { createApp } from "../../src/app.ts";
import { type DB, openDb } from "../../src/db.ts";
import { type IssueDiagnostic, issueDiagnosticSchema } from "../../src/issue-diagnostic-schemas.ts";
import { nowMillis, shortId } from "../../src/util.ts";

export const ADMIN = "adm_test";
export const DAY = 86_400_000;
export const COMMIT = "8f464ccac3c332167104310e84ac399df933edea";
export const OTHER_COMMIT = "1260a06".padEnd(40, "0");
export const UPDATE = "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10";
export const TRACE = "a".repeat(32);

type App = { id: string; publicKey: string };
export let db: DB;
export let server: ReturnType<typeof createApp>;
export let shop: App;
export let other: App;
export let at: number;

export const call = async (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => {
  const res = await server.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.token ?? ADMIN}` },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
};
export const createShop = async (name: string): Promise<App> =>
  (await call("/api/apps", { method: "POST", body: { name } })).body;
export const send = async (events: Record<string, unknown>[], device?: Record<string, unknown>, app = shop) => {
  const res = await server.request(`/v1/ingest?key=${app.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ device, events: events.map((e) => ({ id: shortId(), ts: at, ...e })) }),
  });
  const { accepted } = (await res.json()) as { accepted: number };
  expect(accepted).toBe(events.length);
};
export const ctx = { platform: "ios", appVersion: "2.4.0", buildNumber: "241" };
export const failure = (over: Record<string, unknown> = {}) => ({
  kind: "error",
  type: "TypeError",
  message: "Cannot read total",
  stack: "TypeError: Cannot read total\n    at pay (app/screens/Checkout.tsx:41:9)",
  fatal: true,
  handled: false,
  fingerprint: "checkout",
  sessionId: "session-0001",
  userId: "user-8841",
  ctx,
  ...over,
});
export const request = (over: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) => ({
  kind: "perf",
  name: "http.request",
  value: 120,
  unit: "ms",
  sessionId: "session-0001",
  userId: "user-8841",
  attrs: { method: "POST", host: "api.example.com", path: "/orders", status: 500, ...attrs },
  ...over,
});
export const issueId = (app = shop) =>
  (db.prepare("SELECT id FROM issues WHERE app_id = ? ORDER BY last_seen DESC").get(app.id) as { id: string }).id;
export const path = (app = shop, issue = issueId(app)) => `/api/apps/${app.id}/issues/${issue}/diagnostic`;
export const diagnostic = async () => {
  const { status, body } = await call(path());
  expect(status).toBe(200);
  // The schema drops what it does not know, so being equal means that nothing else left the server.
  expect(issueDiagnosticSchema.parse(body)).toEqual(body);
  return body as IssueDiagnostic;
};
export const token = async (scopes: string[], appIds: string[] | null) =>
  (await call("/api/access/tokens", { method: "POST", body: { name: "Agent", scopes, appIds } })).body.secret as string;
export const exports = () =>
  db.prepare("SELECT app_id, actor_kind, target, details FROM audit_log WHERE action = 'issue.export'").all() as object[];

/** Starts every test from an empty server with two apps. */
export const reset = async () => {
  at = nowMillis() - 60_000;
  db = openDb(":memory:");
  server = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  [shop, other] = [await createShop("Shop"), await createShop("Other")];
};
