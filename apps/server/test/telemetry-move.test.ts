// What an earlier version left in the main database goes to the file of the telemetry, whole and once, wherever it stops.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests need real files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { type DB, openDb } from "../src/db.ts";
import { openTelemetry } from "../src/telemetry-file.ts";
import { hasOldTelemetry, leftToMove, moveTelemetry } from "../src/telemetry-move.ts";
import { makeOld, OLD_TABLES, rowsOf } from "./helpers/old-telemetry.ts";
import { BOTH, logs } from "./helpers/otlp-logs.ts";
import { openWorld, request, SHOP, span, together, traceId } from "./helpers/otlp.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pulso-move-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A database with 1,200 spans and as many logs, which are three parts of each, in two services. */
const before = async () => {
  const path = join(dir, "pulso.db");
  const w = openWorld({}, openDb(path));
  const { id } = await w.newApp();
  const { secret } = await w.newCredential(id, { signals: BOTH });
  const spans = (n: number) => Array.from({ length: n }, (_, i) => span({ name: `GET /${i % 7}`, error: i % 5 === 0, at: i }));
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ at: i, body: `failed ${"abc"[i % 3]}`, trace: traceId(i) }));
  const other = { ...SHOP, "service.name": "mail" };
  await w.send(secret, together(request(spans(700)), request(spans(500), other)));
  for (const resource of [SHOP, other]) await w.send(secret, logs(lines(600), resource), { path: "/v1/logs" });
  const answers = async (server: typeof w) => {
    server.now = w.now;
    const paths = [
      "backend-traces?limit=100",
      "backend-operations",
      "backend-logs?limit=100",
      "backend-log-groups",
      "backend-telemetry",
    ];
    const all = await Promise.all(paths.map((p) => server.api(`/api/apps/${id}/${p}`)));
    return all.map(({ status, body }) => ({ status, body: { ...body, cursor: null, next: null } }));
  };
  const expected = await answers(w);
  const rows = rowsOf(w.telemetryDb);
  makeOld(w.db, w.telemetryDb);
  w.db.close();
  return { path, id, secret, answers, expected, rows };
};
const step = (moving: Generator<number, void>) => moving.next().done !== true;
/** The counters of each source are what it has. */
const counted = (db: DB) =>
  db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM backend_sources s WHERE spans != (SELECT COUNT(*) FROM backend_spans WHERE source_id = s.id)) +
        (SELECT COUNT(*) FROM backend_log_sources s WHERE logs != (SELECT COUNT(*) FROM backend_logs WHERE source_id = s.id)) wrong`,
    )
    .get();

describe("a database from before the file of the telemetry", () => {
  it("answers the same after the upgrade, and no longer has the old tables", async () => {
    const { path, answers, expected, rows } = await before();
    const w = openWorld({ telemetry: { path: join(dir, "pulso-telemetry.db") } }, openDb(path));
    await w.app.runTelemetry({ kind: "sweep" });
    expect(await answers(w)).toEqual(expected);
    expect(rowsOf(w.telemetryDb)).toEqual(rows);
    expect(hasOldTelemetry(w.db)).toBe(false);
    for (const table of OLD_TABLES) expect(w.db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table)).toBeUndefined();
    expect(w.db.prepare("SELECT value FROM server_state WHERE key = 'telemetry_used'").get()).toBeDefined();
    w.db.close();
  });

  it("goes on after a stop in any part, also between both files, without losing or repeating anything", async () => {
    const { path, rows } = await before();
    const file = join(dir, "t.db");
    for (let stops = 0; stops < 20; stops++) {
      const [main, db] = [openDb(path), openTelemetry(file)];
      const left = leftToMove(main);
      // Each time it stops one step later. A part is in the new file, and the old one does not get to delete it.
      const broken = new Proxy(main, {
        get: (target, key) => {
          if (key !== "prepare") return Reflect.get(target, key, target).bind?.(target) ?? Reflect.get(target, key, target);
          return (sql: string) => {
            if (stops % 2 === 1 && sql.startsWith("DELETE FROM backend_logs"))
              return {
                run: () => {
                  throw new Error("stopped");
                },
              };
            return target.prepare(sql);
          };
        },
      });
      const moving = moveTelemetry(broken, db, () => true);
      let finished = false;
      try {
        finished = !step(moving);
      } catch (error) {
        expect((error as Error).message).toBe("stopped");
      }
      expect(counted(db)).toEqual({ wrong: 0 });
      if (!finished && stops % 2 === 0) expect(leftToMove(main)).toBeLessThan(left);
      const done = finished ? rowsOf(db) : null;
      main.close();
      db.close();
      if (!done) continue;
      expect(done).toEqual(rows);
      expect(stops).toBeGreaterThan(2);
      return;
    }
    throw new Error("It never finished");
  });

  it("takes what came first, keeps the newest at hand from the first part, and waits for room", async () => {
    const { path } = await before();
    const [main, db] = [openDb(path), openTelemetry(join(dir, "t.db"))];
    let room = false;
    const moving = moveTelemetry(main, db, () => room);
    expect(moving.next().value).toBeLessThan(100);
    const newest = db.prepare("SELECT MIN(id) low, MAX(id) high, COUNT(*) n FROM backend_spans").get();
    expect(newest).toEqual({ low: 701, high: 1_200, n: 500 });
    expect(moving.next().value).toBeGreaterThan(1_000);
    expect(leftToMove(main)).toBe(1_400);
    room = true;
    while (step(moving));
    expect(db.prepare("SELECT COUNT(*) n FROM backend_spans").get()).toEqual({ n: 1_200 });
    main.close();
    db.close();
  });

  it("adds what an earlier version stored while somebody went back to it", async () => {
    const { path, rows } = await before();
    const w = openWorld({ telemetry: { path: join(dir, "t.db") } }, openDb(path));
    await w.app.runTelemetry({ kind: "sweep" });
    // The earlier version made its tables again, and its ids began at 1.
    const later = openWorld({});
    const { id: appId } = await later.newApp();
    const { secret } = await later.newCredential(appId, { signals: BOTH });
    await later.send(secret, request([span({ name: "GET /later" })]));
    await later.send(secret, logs([{ body: "later" }]), { path: "/v1/logs" });
    later.telemetryDb
      .prepare("UPDATE backend_sources SET app_id = ?")
      .run((w.db.prepare("SELECT id FROM apps").get() as { id: string }).id);
    later.telemetryDb
      .prepare("UPDATE backend_log_sources SET app_id = ?")
      .run((w.db.prepare("SELECT id FROM apps").get() as { id: string }).id);
    later.telemetryDb.exec("DELETE FROM backend_log_requests");
    makeOld(w.db, later.telemetryDb);
    const moving = moveTelemetry(w.db, w.telemetryDb, () => true);
    while (step(moving));
    expect(w.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_spans").get()).toEqual({ n: rows.backend_spans!.length + 1 });
    expect(w.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_logs").get()).toEqual({ n: rows.backend_logs!.length + 1 });
    expect(w.rows().at(-1)).toMatchObject({ id: 1_201, name: "GET /later", service: "shop" });
    expect(w.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_sources").get()).toEqual({ n: 2 });
    expect(counted(w.telemetryDb)).toEqual({ wrong: 0 });
    w.db.close();
    later.db.close();
  });
});
