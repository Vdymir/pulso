// The tables of the spans in a real file: a database from before them, a backup, and how much of them a report reads.
import { afterEach, beforeEach, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests need real files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { createBackendTraceReport } from "../src/backend-trace-report.ts";
import { createBackup } from "../src/backup.ts";
import { openDb } from "../src/db.ts";
import { openTelemetry } from "../src/telemetry-file.ts";
import { HOUR, openWorld, request, span, START } from "./helpers/otlp.ts";

const TABLES = ["backend_intake", "backend_credentials"];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pulso-traces-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("adds its tables to a database that has none, and changes nothing else", async () => {
  const path = join(dir, "old.db");
  const old = openDb(path);
  const w = openWorld({}, old);
  const { id } = await w.newApp();
  for (const table of TABLES) old.exec(`DROP TABLE ${table}`);
  const before = old.prepare("SELECT * FROM apps").all();
  old.close();

  // Twice, because it happens on every start.
  openDb(path).close();
  const upgraded = openWorld({}, openDb(path));
  expect(upgraded.db.prepare("SELECT * FROM apps").all()).toEqual(before);
  const { secret } = await upgraded.newCredential(id);
  expect((await upgraded.send(secret, request([span()]))).rejected).toBeNull();
  expect(upgraded.rows()).toHaveLength(1);
  upgraded.db.close();
});

it("is part of a backup that asks for it, and the credentials always are", async () => {
  const path = join(dir, "pulso.db");
  const telemetry = join(dir, "pulso-telemetry.db");
  const w = openWorld({ telemetry: { path: telemetry } }, openDb(path));
  const { id } = await w.newApp();
  const { secret } = await w.newCredential(id);
  await w.send(secret, request([span(), span()]));
  const backup = createBackup(path, join(dir, "backups"), START, undefined, telemetry);
  w.db.close();
  const restored = openWorld({ telemetry: { path: backup.telemetry!.path! } }, openDb(backup.path));
  expect(restored.rows()).toHaveLength(2);
  expect((await restored.send(secret, request([span()]))).rejected).toBeNull();
  restored.db.close();
});

it("reads the newest spans when there are too many, the same time of every service, and says so", () => {
  const db = openTelemetry(":memory:");
  db.exec(`INSERT INTO backend_sources (id, app_id, environment, service, first_seen, last_seen)
    VALUES (1, 'a', 'production', 'loud', 0, 0), (2, 'a', 'production', 'quiet', 0, 0)`);
  db.exec(
    "INSERT INTO backend_operations (id, source_id, kind, name, last_seen) VALUES (1, 1, 2, 'GET /l', 0), (2, 2, 2, 'GET /q', 0)",
  );
  // Half of what a report reads goes to each service: the loud one has 10,000 more, one in each millisecond.
  const insert = (source: number, count: number, everyUs: number) =>
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})
      INSERT INTO backend_spans (source_id, operation_id, trace_id, span_id, start_us, duration_us, error, entry, received_at)
      SELECT ${source}, ${source}, 't' || ${source} || i, 's', ${START * 1_000} + i * ${everyUs}, 1000, 0, 1, 0 FROM n`);
  insert(1, 110_000, 1_000);
  insert(2, 110, 1_000_000);
  const report = createBackendTraceReport(db, { days: 7, now: () => START + HOUR });
  const { onlyFrom, from, operations } = report.operations("a", { sort: "recent" });
  expect(from).toBeLessThan(START);
  expect(onlyFrom).toBe(START + 10_000);
  expect(operations.map((o) => [o.operation, o.received])).toEqual([
    ["GET /l", 100_000],
    ["GET /q", 100],
  ]);
  expect(report.operations("a", { sort: "recent", service: "quiet" })).toMatchObject({
    onlyFrom: null,
    operations: [{ received: 110 }],
  });
  db.close();
});
