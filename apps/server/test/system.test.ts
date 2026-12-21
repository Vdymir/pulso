import { afterEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a database file in a temporary directory.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a database file in a temporary directory.
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { type DatabaseStatus, systemChecks, WAL_LIMIT } from "../src/system.ts";
import { DAY } from "../src/util.ts";

const ADMIN = "adm_test";
const NOW = 1_700_000_000_000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const setup = (path = ":memory:") => {
  const db = openDb(path);
  const app = createApp(db, { adminToken: ADMIN, publicUrl: "http://localhost", now: () => NOW });
  const api = (url: string, init: { bearer?: string; body?: unknown } = {}) =>
    app.request(url, {
      method: init.body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const createAppNamed = async (name: string) =>
    (await (await api("/api/apps", { bearer: ADMIN, body: { name } })).json()) as { id: string };
  return { db, api, createAppNamed };
};

const received = (db: DB, appId: string, ages: number[]) => {
  const insert = db.prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at) VALUES (?, ?, 'track', 'e', ?, ?)");
  ages.forEach((age, i) => insert.run(`${appId}-${i}`, appId, NOW - age, NOW - age));
};

describe("GET /health", () => {
  it("answers ok without a credential while the database reads", async () => {
    const { db, api } = setup();
    cleanups.push(() => db.close());
    const res = await api("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("answers 503 and nothing else when the database cannot be read", async () => {
    const { db, api } = setup();
    db.close();
    const res = await api("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });
});

describe("GET /api/system", () => {
  it("is only for admins", async () => {
    const { db, api } = setup();
    cleanups.push(() => db.close());
    expect((await api("/api/system")).status).toBe(401);
    const created = await api("/api/access/tokens", { bearer: ADMIN, body: { name: "mcp", scopes: ["read"] } });
    const { secret } = (await created.json()) as { secret: string };
    expect((await api("/api/system", { bearer: secret })).status).toBe(403);
  });

  it("counts the events each app received in the last 24 hours and 7 days", async () => {
    const { db, api, createAppNamed } = setup();
    cleanups.push(() => db.close());
    const a = await createAppNamed("A");
    const b = await createAppNamed("B");
    received(db, a.id, [0, DAY, DAY + 1, 7 * DAY, 7 * DAY + 1]);

    const res = await api("/api/system", { bearer: ADMIN });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { apps: unknown }).apps).toEqual([
      { id: a.id, name: "A", events24h: 2, events7d: 4 },
      { id: b.id, name: "B", events24h: 0, events7d: 0 },
    ]);
  });

  it("reports null for the files and volume of an in-memory database", async () => {
    const { db, api } = setup();
    cleanups.push(() => db.close());
    expect(await (await api("/api/system", { bearer: ADMIN })).json()).toEqual({
      checkedAt: NOW,
      version: pkg.version,
      bunVersion: Bun.version,
      startedAt: NOW,
      database: { sizeBytes: null, walBytes: null, freeBytes: 0, diskFreeBytes: null, diskTotalBytes: null },
      apps: [],
      checks: [],
    });
  });

  it("measures a database file without exposing where it is", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pulso-system-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { db, api } = setup(join(dir, "pulso.db"));
    cleanups.push(() => db.close());

    const text = await (await api("/api/system", { bearer: ADMIN })).text();
    expect(text).not.toContain("pulso-system-");
    const { database, checks } = JSON.parse(text) as { database: DatabaseStatus; checks: { id: string }[] };
    expect(database.sizeBytes).toBeGreaterThan(0);
    expect(database.walBytes).toBeGreaterThan(0);
    expect(database.diskFreeBytes).toBeGreaterThan(0);
    expect(database.diskTotalBytes).toBeGreaterThanOrEqual(database.diskFreeBytes as number);
    expect(checks.map((c) => c.id)).toEqual(["disk_space", "wal_size"]);
  });
});

describe("system checks", () => {
  const GIB = 1024 ** 3;
  const levels = (status: Partial<DatabaseStatus>) =>
    Object.fromEntries(
      systemChecks({
        sizeBytes: GIB,
        walBytes: 0,
        freeBytes: 0,
        diskFreeBytes: 50 * GIB,
        diskTotalBytes: 100 * GIB,
        ...status,
      }).map((c) => [c.id, c.level]),
    );

  it("warns below 20% free disk and flags a risk below 5%", () => {
    expect(levels({ diskFreeBytes: 20 * GIB }).disk_space).toBe("ok");
    expect(levels({ diskFreeBytes: 19 * GIB }).disk_space).toBe("warn");
    expect(levels({ diskFreeBytes: 5 * GIB }).disk_space).toBe("warn");
    expect(levels({ diskFreeBytes: 4 * GIB }).disk_space).toBe("risk");
  });

  it("flags a risk when the WAL no longer fits, whatever the share of free disk", () => {
    expect(levels({ walBytes: 60 * GIB }).disk_space).toBe("risk");
    expect(levels({ diskFreeBytes: 40 * 1024 ** 2, diskTotalBytes: 100 * 1024 ** 2 }).disk_space).toBe("risk");
  });

  it("warns about an oversized WAL", () => {
    expect(levels({ walBytes: WAL_LIMIT }).wal_size).toBe("ok");
    expect(levels({ walBytes: WAL_LIMIT + 1 }).wal_size).toBe("warn");
  });
});
