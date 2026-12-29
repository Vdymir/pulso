import { afterAll, beforeAll, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- workers open the database by its path, so it must be a real file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { type DB, openDb, tx } from "../src/db.ts";
import { createQueryPool, type HeavyRequest, type QueryRunner } from "../src/queries.ts";
import { seedDemo } from "../src/seed.ts";
import { logs } from "./helpers/otlp-logs.ts";
import { request, span, START, traceId } from "./helpers/otlp.ts";

const ADMIN = "adm_test";
const config = { adminToken: ADMIN, publicUrl: "https://pulso.example.com" };
const dir = mkdtempSync(join(tmpdir(), "pulso-queries-"));
const dbPath = join(dir, "demo.db");
const telemetry = { path: join(dir, "demo-telemetry.db") };
let db: DB;
let pool: ReturnType<typeof createQueryPool>;
let id: string;

const auth = { authorization: `Bearer ${ADMIN}` };
const value = (sql: string) => String(Object.values(db.prepare(sql).get(id) as Record<string, unknown>)[0]);
const portfolio: HeavyRequest = {
  method: "GET",
  route: "/api/portfolio",
  url: "http://localhost/api/portfolio",
  params: {},
  principal: null,
  body: new Uint8Array(),
};

beforeAll(() => {
  db = openDb(dbPath);
  id = seedDemo(db, { scale: 0.05 }).find((r) => r.name === "FitTrack")!.appId!;
  pool = createQueryPool({ dbPath, telemetryPath: telemetry.path, publicUrl: config.publicUrl });
}, 30_000);
afterAll(() => {
  pool.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("query workers", () => {
  it("answer every heavy route exactly as the server does", async () => {
    const here = createApp(db, { ...config, telemetry });
    const there = createApp(db, { ...config, telemetry, queries: pool });
    const user = encodeURIComponent(value("SELECT user_key FROM sessions WHERE app_id = ? AND user_key IS NOT NULL"));
    const session = value("SELECT id FROM sessions WHERE app_id = ? AND user_key IS NOT NULL");
    const app = `/api/apps/${id}`;
    const steps = ["app_opened", "paywall_viewed"];
    const [candidate, baseline] = (
      db
        .prepare(
          `SELECT app_version v FROM sessions WHERE app_id = ? AND platform = 'ios' GROUP BY app_version
           ORDER BY MAX(started_at) DESC, COUNT(*) DESC LIMIT 2`,
        )
        .all(id) as { v: string }[]
    ).map(({ v }) => ({ appVersion: v }));
    // Fixed days: the answer has the period that was read, and the default one ends right now.
    const range = db.prepare("SELECT date('now', '-31 days') \"from\", date('now', '-2 days') \"to\"").get();
    const window = { mode: "concurrent", range };
    const comparison = { platform: "ios", baseline, candidate, window, conversion: "paywall_viewed", funnel: { steps } };
    const issue = `${app}/issues/${value("SELECT id FROM issues WHERE app_id = ? ORDER BY count DESC")}`;
    const targets = [{ platform: "ios", appVersion: candidate!.appVersion }];
    const deployment = { deploymentId: "d1", releaseId: "r1", environment: "production", targets };
    const commit = (digit: string) => digit.repeat(40);
    for (const [method, path, body] of [
      ["POST", `${app}/releases`, { releaseId: "r1", commitSha: commit("b") }],
      ["POST", `${app}/deployments`, deployment],
      ["PATCH", `${issue}/fixes/pr-1`, { affectedCommit: commit("a"), fixCommit: commit("b") }],
    ] as const)
      expect((await here.request(path, { method, headers: auth, body: JSON.stringify(body) })).status).toBeLessThan(300);
    // A service that was down yesterday.
    db.exec(
      `INSERT INTO services (id, app_id, environment, name, created_at, updated_at) VALUES ('api', '${id}', 'production', 'api', 0, 0)`,
    );
    const { down } = db.prepare("SELECT (unixepoch() - 86400) * 1000 down").get() as { down: number };
    db.prepare(
      `INSERT INTO service_incidents (id, app_id, service_id, service, environment, monitor, target, started_at, started_exact,
         detected_at, last_failure_at, failures, reasons, in_maintenance, ended_at, end_reason)
       VALUES ('down', ?, 'api', 'api', 'production', 'health', 1, ?, 1, ?, ?, 9, '{}', 0, ?, 'recovered')`,
    ).run(id, down, down, down + 3_600_000, down + 3_600_000);
    // Spans of a backend, from yesterday too.
    const made = await here.request(`${app}/backend-credentials`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Backend", environment: "production", signals: ["traces", "logs"] }),
    });
    const { secret } = (await made.json()) as { secret: string };
    const spans = await here.request("/v1/traces", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-protobuf" },
      body: request([span({ trace: traceId(1), at: down - START })]) as Uint8Array<ArrayBuffer>,
    });
    expect((await spans.arrayBuffer()).byteLength).toBe(0);
    const written = await here.request("/v1/logs", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-protobuf" },
      body: logs([{ at: down - START, trace: traceId(1) }, { at: down - START }]) as Uint8Array<ArrayBuffer>,
    });
    expect((await written.arrayBuffer()).byteLength).toBe(0);
    const traces = `from=${down - 3_600_000}&to=${down + 3_600_000}`;
    const requests: [path: string, body?: unknown][] = [
      [`${app}/backend-traces?${traces}`],
      [`${app}/backend-traces?sort=name`],
      [`${app}/backend-traces/${traceId(1)}`],
      [`${app}/backend-traces/missing`],
      [`${app}/distributed-traces/${traceId(1)}`],
      [`${app}/distributed-traces/missing`],
      [`${app}/backend-operations?${traces}`],
      [`${app}/backend-logs?${traces}&text=payment`],
      [`${app}/backend-logs?level=loud`],
      [`${app}/backend-log-groups?${traces}`],
      ["/api/portfolio?days=7"],
      ["/api/portfolio/incidents"],
      [`${app}/overview?days=30`],
      [`${app}/events`],
      [`${app}/events/app_opened?prop=source`],
      [`${app}/retention`],
      [`${app}/payer-alerts`],
      [`${app}/issues?status=open`],
      [`${issue}/diagnostic`],
      [`${issue}/diagnostic?occurrence=missing`],
      [`${issue}/occurrences?limit=10`],
      [`${issue}/fixes/pr-1/verification`],
      [`${issue}/fixes/missing/verification`],
      [`${app}/issues/missing/diagnostic`],
      [`${app}/performance`],
      [`${app}/attribution`],
      [`${app}/attribution?by=nothing`],
      [`${app}/attribution/conversion?goal=paywall_viewed`],
      [`${app}/traces`],
      [`${app}/release-health`],
      [`${app}/revenue?sandbox=1`],
      [`${app}/revenue/ltv`],
      [`${app}/users/${user}`],
      [`${app}/users/${user}/sessions`],
      [`${app}/users/${user}/sessions/${session}`],
      [`${app}/users/${user}/sessions/missing`],
      [`${app}/users/${user}/export`],
      [`${app}/service-incidents/down/impact`],
      [`${issue}/service-incidents`],
      [`${app}/services/api/telemetry`],
      [`${app}/reports/options`],
      [`${app}/reports/missing/data`],
      [`${app}/experiments/saved/${value("SELECT id FROM experiments WHERE app_id = ?")}/results`],
      [`${app}/surveys/${value("SELECT id FROM surveys WHERE app_id = ?")}/results`],
      ["/api/apps/missing/overview"],
      [`${app}/funnel`, { steps }],
      [`${app}/funnel`, { steps: [] }],
      [`${app}/funnel/breakdown`, { steps, by: "platform" }],
      [`${app}/paths`, { event: "app_opened" }],
      [`${app}/release-comparison/options`],
      [`${app}/release-comparison`, comparison],
      [`${app}/release-comparison`, { ...comparison, candidate: comparison.baseline }],
      [`${app}/release-recommendations`],
      [`${app}/release-recommendations`, { platform: "ios", baseline, candidate, since: String(Object.values(range!)[0]) }],
      [`${app}/release-recommendations`, { platform: "ios", baseline, candidate }],
      [`${app}/cohorts/preview`, { definition: "wrong" }],
      [`${app}/reports/preview`, {}],
    ];
    const answer = async (server: typeof here, path: string, body: unknown) => {
      const init = body ? { method: "POST", headers: auth, body: JSON.stringify(body) } : { headers: auth };
      const response = await server.request(path, init);
      // When the report was made is the only thing that may differ.
      const moments = /"((computedAt|exportedAt|generatedAt|deleteAfter)":[^,}]+|to":\d{13})/g;
      const text = (await response.text()).replace(moments, "");
      const headers = Object.fromEntries(response.headers);
      return { path, status: response.status, headers, text };
    };
    for (const [path, body] of requests) {
      const expected = await answer(here, path, body);
      expect(expected.status).not.toBe(500);
      expect(await answer(there, path, body)).toEqual(expected);
    }
  }, 30_000);

  it("see what the server just wrote", async () => {
    const server = createApp(db, { ...config, queries: pool });
    const count = async () => ((await (await server.request("/api/portfolio", { headers: auth })).json()) as any).apps.length;
    const before = await count();
    await server.request("/api/apps", { method: "POST", headers: auth, body: JSON.stringify({ name: "New" }) });
    expect(await count()).toBe(before + 1);
  });

  it("stop after a while without queries, and start again with the next one", async () => {
    const small = createQueryPool({ dbPath, publicUrl: config.publicUrl }, 2, 50);
    try {
      const both = Promise.all([small.run(portfolio), small.run(portfolio)]);
      // Counted now: on a busy machine, the first worker to finish may stop before the other one answers.
      expect(small.workers()).toBe(2);
      await both;
      for (let i = 0; i < 100 && small.workers() > 0; i++) await Bun.sleep(20);
      expect(small.workers()).toBe(0);
      expect((await small.run(portfolio)).status).toBe(200);
      expect(small.workers()).toBe(1);
    } finally {
      small.close();
    }
  });

  it("start on demand, up to the limit, and wait their turn", async () => {
    const small = createQueryPool({ dbPath, publicUrl: config.publicUrl }, 2);
    try {
      expect(small.workers()).toBe(0);
      await small.run(portfolio);
      expect(small.workers()).toBe(1);
      const all = await Promise.all(Array.from({ length: 5 }, () => small.run(portfolio)));
      expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(small.workers()).toBe(2);
    } finally {
      small.close();
    }
  });

  it("reject a query that fails and keep answering", async () => {
    await expect(pool.run({ ...portfolio, route: "/api/system" })).rejects.toThrow("not a heavy route");
    expect((await pool.run(portfolio)).status).toBe(200);
  });

  it("never run a request that was cancelled while it waited", async () => {
    const single = createQueryPool({ dbPath, publicUrl: config.publicUrl }, 1);
    try {
      const cancelled = new AbortController();
      const first = single.run(portfolio);
      const second = single.run(portfolio, cancelled.signal);
      const third = single.run(portfolio);
      cancelled.abort();
      await expect(second).rejects.toThrow("cancelled");
      expect((await first).status).toBe(200);
      expect((await third).status).toBe(200);
    } finally {
      single.close();
    }
  });

  it("cannot write to the database", async () => {
    const { openReadOnly } = await import("../src/db.ts");
    const reader = openReadOnly(dbPath);
    expect(() => reader.exec("DELETE FROM apps")).toThrow("readonly");
    reader.close();
  });
});

describe("the server's connection", () => {
  /** Holds the write lock from another thread, as a query worker does for a moment, while `write` runs. */
  const whileLocked = async (write: () => void) => {
    const source = `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(${JSON.stringify(dbPath)});
      db.exec("PRAGMA busy_timeout = 5000"); // a worker of an earlier test may still be closing
      db.exec("BEGIN IMMEDIATE");
      postMessage("locked");
      Bun.sleepSync(100);
      db.exec("COMMIT");
      db.close();`;
    const url = URL.createObjectURL(new Blob([source], { type: "application/javascript" }));
    const holder = new Worker(url);
    try {
      await new Promise((resolve, reject) => {
        holder.onmessage = resolve;
        holder.onerror = (event) => reject(new Error(event.message));
      });
      write();
    } finally {
      holder.terminate();
      URL.revokeObjectURL(url);
    }
  };
  const rename = (name: string) => db.prepare("UPDATE apps SET name = ? WHERE id = ?").run(name, id);

  it("waits for a lock instead of losing the write", async () => {
    await whileLocked(() => rename("After the lock"));
    expect(value("SELECT name FROM apps WHERE id = ?")).toBe("After the lock");
  });

  it("waits in a transaction that reads before it writes", async () => {
    rename("Before the lock");
    await whileLocked(() =>
      tx(db, () => {
        const name = value("SELECT name FROM apps WHERE id = ?");
        rename(`${name}, twice`);
      }),
    );
    expect(value("SELECT name FROM apps WHERE id = ?")).toBe("Before the lock, twice");
  });
});

describe("heavy routes", () => {
  const seen: HeavyRequest[] = [];
  const queries: QueryRunner = {
    run: (request) => {
      seen.push(request);
      return Promise.resolve({ status: 200, headers: { "content-type": "application/json" }, body: new Uint8Array([123, 125]) });
    },
  };

  it("reach a worker only after the server has checked who is asking", async () => {
    const server = createApp(db, { ...config, queries });
    expect((await server.request(`/api/apps/${id}/overview`)).status).toBe(401);
    const other = String((db.prepare("SELECT id FROM apps WHERE id <> ?").get(id) as { id: string }).id);
    const created = await server.request("/api/access/tokens", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Other app", scopes: ["read"], appIds: [other] }),
    });
    const { secret } = (await created.json()) as { secret: string };
    const denied = await server.request(`/api/apps/${id}/overview`, { headers: { authorization: `Bearer ${secret}` } });
    expect(denied.status).toBe(404);
    const tooLarge = await server.request(`/api/apps/${id}/reports/preview`, {
      method: "POST",
      headers: auth,
      body: "x".repeat(40_000),
    });
    expect(tooLarge.status).toBe(413);
    expect(seen).toEqual([]);

    const body = JSON.stringify({ steps: ["a", "b"] });
    expect((await server.request(`/api/apps/${id}/funnel?x=1`, { method: "POST", headers: auth, body })).status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", route: "/api/apps/:appId/funnel", params: { appId: id } });
    expect(seen[0]!.url).toEndWith("/funnel?x=1");
    expect(new TextDecoder().decode(seen[0]!.body)).toBe(body);
    expect(seen[0]!.principal?.kind).toBe("owner");
  });

  it("still record the export of a user's data", async () => {
    const server = createApp(db, { ...config, queries });
    await server.request(`/api/apps/${id}/users/ana/export`, { headers: auth });
    const row = db.prepare("SELECT app_id, target FROM audit_log WHERE action = 'user.export' ORDER BY seq DESC").get();
    expect(row).toMatchObject({ app_id: id, target: expect.any(String) });
  });
});
