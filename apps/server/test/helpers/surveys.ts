import { expect } from "bun:test";
import { createApp } from "../../src/app.ts";
import { type DB, openDb } from "../../src/db.ts";
import { nowMillis } from "../../src/util.ts";

const ADMIN = "adm_test";
/** The server clock, which tests move. */
export const fake = { now: 0 };
export let db: DB;
export let app: ReturnType<typeof createApp>;
export let appId: string;
export let key: string;
let n = 0;
export const nextId = () => n++;

export const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};
/** A client call with the public key, sent as text/plain like the SDKs. */
export const client = async (path: string, body: unknown, publicKey = key) => {
  const res = await app.request(`${path}?key=${publicKey}`, { method: "POST", body: JSON.stringify(body) });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    cors: res.headers.get("access-control-allow-origin"),
  } as { status: number; body: any; cors: string | null };
};
export const surveys = (path = "", id = appId) => `/api/apps/${id}/surveys${path}`;

export const questions = [
  { id: "stars", type: "rating", prompt: "How do you like the app?", required: true, lowLabel: "Not at all", highLabel: "A lot" },
  { id: "nps", type: "nps", prompt: "How likely are you to recommend us?" },
  { id: "plan", type: "single", prompt: "Which plan?", choices: ["Free", "Pro"] },
  { id: "uses", type: "multiple", prompt: "What do you use?", choices: ["Charts", "Alerts", "Flags"] },
  { id: "why", type: "text", prompt: "Anything else?" },
];
export const definition = (extra: Record<string, unknown> = {}) => ({ name: "Satisfaction", questions, ...extra });
export const create = async (extra: Record<string, unknown> = {}) => {
  // Clients get surveys in the order they started: keep the clock moving so that order is the creation order.
  fake.now += 1;
  const res = await api(surveys(), { method: "POST", body: definition(extra) });
  expect(res.status).toBe(201);
  return res.body as { id: string; status: string };
};
export const start = async (id: string) => expect((await api(surveys(`/${id}/start`), { method: "POST" })).status).toBe(200);
export const launch = async (extra: Record<string, unknown> = {}) => {
  const s = await create(extra);
  await start(s.id);
  return s.id;
};

export const deliver = async (who: Record<string, unknown> = {}) => {
  const res = await client("/v1/surveys", { platform: "ios", appVersion: "2.0.0", ...who });
  expect(res.status).toBe(200);
  return (res.body.surveys as { id: string }[]).map((s) => s.id);
};
export const respond = (surveyId: string, kind: string, extra: Record<string, unknown> = {}) =>
  client("/v1/surveys/responses", { id: `r${n++}`, surveyId, kind, ts: fake.now, platform: "ios", ...extra });
export const complete = (surveyId: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  respond(surveyId, "completed", { answers, ...extra });

export const audit = async () =>
  (
    (await api("/api/audit?action=survey&limit=200")).body.entries as { action: string; target: string; details: any }[]
  ).reverse();

/** Starts every test from an empty server. */
export const reset = async () => {
  fake.now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => fake.now });
  const created = (await api("/api/apps", { method: "POST", body: { name: "Surveys" } })).body;
  appId = created.id;
  key = created.publicKey;
};
