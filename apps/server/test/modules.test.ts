import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { MODULES } from "../src/modules.ts";

const ADMIN = "adm_test_token_with_more_than_32_characters";
const NOW = Date.UTC(2026, 11, 26, 12);
let db: DB;
let app: ReturnType<typeof createApp>;

const admin = async (path: string, method = "GET", body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { authorization: `Bearer ${ADMIN}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
};

beforeEach(() => {
  // Ingest and the report periods read the system clock, not `now`.
  setSystemTime(NOW);
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://example.invalid", now: () => NOW });
});

afterEach(() => {
  setSystemTime();
});

it("gives an app every module unless it chooses, also those of older databases", async () => {
  const { body } = await admin("/api/apps", "POST", { name: "Demo" });
  expect(body.modules).toEqual([...MODULES]);
  // An unknown name, from a newer version of Pulso, never leaves the app without modules.
  db.prepare("UPDATE apps SET modules = ? WHERE id = ?").run('["future"]', body.id);
  expect((await admin(`/api/apps/${body.id}`)).body.modules).toEqual([...MODULES]);
});

it("saves the chosen modules once each and in order, and records the change", async () => {
  const { body: created } = await admin("/api/apps", "POST", { name: "Demo", modules: ["errors"] });
  expect(created.modules).toEqual(["errors"]);
  const { body } = await admin(`/api/apps/${created.id}`, "PATCH", { modules: ["flags", "errors", "flags"] });
  expect(body.modules).toEqual(["errors", "flags"]);
  expect((await admin("/api/apps")).body[0].modules).toEqual(["errors", "flags"]);
  // Other changes leave them alone.
  expect((await admin(`/api/apps/${created.id}`, "PATCH", { name: "New" })).body.modules).toEqual(["errors", "flags"]);
  const log = db.prepare("SELECT details FROM audit_log WHERE action = 'app.update' ORDER BY at, id").all() as {
    details: string;
  }[];
  expect(log.map((e) => JSON.parse(e.details))).toContainEqual({ modules: ["errors", "flags"] });
});

it("refuses an empty list and unknown modules", async () => {
  const { body } = await admin("/api/apps", "POST", { name: "Demo" });
  for (const modules of [[], ["future"], "errors"]) {
    expect(await admin("/api/apps", "POST", { name: "Other", modules })).toEqual({
      status: 400,
      body: { error: "Choose at least one module" },
    });
    expect((await admin(`/api/apps/${body.id}`, "PATCH", { modules })).status).toBe(400);
  }
});

it("adds up and lists only what each app shows in the portfolio", async () => {
  const { body: all } = await admin("/api/apps", "POST", { name: "All" });
  const { body: errors } = await admin("/api/apps", "POST", { name: "Errors", modules: ["errors"] });
  const { body: usage } = await admin("/api/apps", "POST", { name: "Usage", modules: ["analytics"] });
  for (const a of [all, errors, usage]) {
    const record = (over: object) => ({ ts: NOW - 1000, anonymousId: "ana", sessionId: `s-${a.id}`, ...over });
    await app.request(`/v1/ingest?key=${a.publicKey}`, {
      method: "POST",
      body: JSON.stringify({
        events: [
          record({ id: `${a.id}-start`, kind: "session_start" }),
          record({ id: `${a.id}-error`, kind: "error", type: `Boom ${a.name}`, message: "x", fatal: false }),
        ],
      }),
    });
  }
  const { body } = await admin("/api/portfolio?days=7");
  expect(body.apps.map((a: any) => [a.modules.length, a.activeUsers, a.openIssues])).toEqual([
    [MODULES.length, 1, 1],
    [1, 1, 1],
    [1, 1, 1],
  ]);
  // The app that only tracks errors keeps its figure, but the total skips what it hides.
  expect(body.totals.activeUsers).toBe(2);
  const { body: page } = await admin("/api/portfolio/incidents?days=7");
  expect(page.rows.map((r: any) => r.appName).sort()).toEqual(["All", "Errors"]);
});

it("keeps storing the data of a module that is off, and says when it arrived", async () => {
  const { body } = await admin("/api/apps", "POST", { name: "Demo", modules: ["errors"] });
  const sent = await app.request(`/v1/ingest?key=${body.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: [{ id: "e1", ts: NOW, kind: "track", name: "tap", anonymousId: "a" }] }),
  });
  expect(await sent.json()).toEqual({ accepted: 1, rejected: 0 });
  expect((await admin(`/api/apps/${body.id}/modules`)).body).toEqual({
    modules: ["errors"],
    lastData: { errors: null, analytics: NOW, performance: null, feedback: null, revenue: null },
  });
});
