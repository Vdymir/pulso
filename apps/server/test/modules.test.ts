import { beforeEach, expect, it } from "bun:test";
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
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://example.invalid", now: () => NOW });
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
