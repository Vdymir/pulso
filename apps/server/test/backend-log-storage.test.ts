// What the logs take, when they go away, and databases from before them.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests need real files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { parseLogConfig } from "../src/backend-limits.ts";
import { LOG_LIMITS } from "../src/backend-log-levels.ts";
import { createBackup } from "../src/backup.ts";
import { openDb } from "../src/db.ts";
import { openTelemetry } from "../src/telemetry-file.ts";
import { DAY } from "../src/util.ts";
import { HOUR, openWorld, request, SHOP, span, START } from "./helpers/otlp.ts";
import { logs, logWorlds, type LogWorld } from "./helpers/otlp-logs.ts";

const ready = logWorlds();
const TABLES = ["backend_logs", "backend_log_groups", "backend_log_requests", "backend_log_erased", "backend_log_sources"];
const count = (w: Pick<LogWorld, "telemetryDb">, table: string) =>
  (w.telemetryDb.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
/** Words without digits, which stay in a template. */
const word = (n: number) => `w${[...String(n)].map((d) => "abcdefghij"[Number(d)]).join("")}`;

describe("the space of the logs", () => {
  it("leaves its last part for errors, and then takes nothing", async () => {
    const w = await ready();
    await w.write([{}]);
    const fill = (share: number) =>
      w.telemetryDb.prepare("UPDATE backend_log_sources SET bytes = ?").run(share * LOG_LIMITS.defaultMegabytes * 1_000_000);
    const state = async () => (await w.telemetry()).storage.state;
    expect(await state()).toBe("ok");
    fill(0.85);
    expect(await state()).toBe("nearly_full");
    fill(0.95);
    expect(await state()).toBe("errors_only");
    const mixed = await w.sendLogs(logs([{ severity: 13 }, { severity: 17 }]));
    expect(mixed).toMatchObject({ status: 200, rejected: 1, message: expect.stringContaining("storage_full") });
    fill(1);
    expect(await state()).toBe("full");
    expect((await w.sendLogs(logs([{ severity: 21, at: 1 }]))).rejected).toBe(1);
    // The space of the traces is another one.
    expect((await w.send(w.secret, request([span()]))).rejected).toBeNull();
    // Another app that may send logs has a right to half.
    fill(0.6);
    expect(await state()).toBe("ok");
    const other = (await w.newApp("Other")).id;
    await w.newCredential(other);
    expect(await state()).toBe("ok");
    await w.newCredential(other, { signals: ["logs"] });
    expect(await state()).toBe("full");
  });

  it("does not grow with texts that are always different, and leaves a place for errors", async () => {
    const w = await ready();
    const different = (severity: number, prefix: string) =>
      Array.from({ length: LOG_LIMITS.groupsPerSource }, (_, i) => ({ severity, body: `${prefix} ${word(i)}`, at: i }));
    await w.write(different(13, "slow"));
    expect(count(w, "backend_log_groups")).toBe(LOG_LIMITS.groupsPerSource / 2 + 1);
    await w.write(different(17, "failed"));
    // One more for what did not fit.
    expect(count(w, "backend_log_groups")).toBe(LOG_LIMITS.groupsPerSource);
    expect(count(w, "backend_logs")).toBe(2 * LOG_LIMITS.groupsPerSource);
    expect((await w.groups({ text: "(other messages)" })).groups).toMatchObject([
      { message: "(other messages)", level: "error" },
    ]);
  });

  it("has a limit of services", async () => {
    const w = await ready();
    const service = (n: number) => logs([{}], { ...SHOP, "service.name": `s${n}` });
    for (let i = 0; i < LOG_LIMITS.sourcesPerApp; i++) await w.sendLogs(service(i));
    const sent = await w.sendLogs(service(99));
    expect(sent).toMatchObject({ rejected: 1, message: expect.stringContaining("too_many_services") });
  });
});

describe("logs that expire", () => {
  it("go away by when they came, with all that was theirs", async () => {
    const w = await ready({}, { logs: { text: "message" } });
    await w.write([{ body: "order 1 failed" }, { body: "old one" }], { ...SHOP, "service.version": "1.2.3" });
    w.now += 2 * DAY;
    await w.write([{ body: "order 2 failed", at: 2 * DAY }]);
    w.now += DAY + 1;
    await Effect.runPromise(w.app.pruneTelemetry);
    expect((await w.search({ from: 0 })).logs.map((l) => l.message)).toEqual(["order 2 failed"]);
    expect(count(w, "backend_log_groups")).toBe(1);
    expect(await w.telemetry()).toMatchObject({ sources: [{ logs: 1, messages: 1 }] });
    w.now += 3 * DAY;
    await Effect.runPromise(w.app.pruneTelemetry);
    for (const table of TABLES) expect(count(w, table)).toBe(0);
    expect((await w.telemetry()).storage.bytes).toBe(0);
  });
});

it("erases them with their app, and not those of another", async () => {
  const w = await ready();
  await w.write([{}, {}]);
  const other = (await w.newApp("Other")).id;
  const { secret } = await w.newCredential(other, { signals: ["logs"] });
  await w.sendLogs(logs([{}]), {}, secret);
  const { status } = await w.api(w.base, { method: "DELETE", body: { confirm: "Shop" } });
  expect(status).toBeLessThan(300);
  for (const table of TABLES.filter((t) => t !== "backend_log_erased")) expect(count(w, table)).toBe(1);
  expect(w.db.prepare("SELECT app_id FROM backend_log_intake").all()).toEqual([{ app_id: other }]);
});

describe("a database in a file", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pulso-logs-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("from before the logs gets its tables, and its credentials go on with traces only", async () => {
    const path = join(dir, "old.db");
    const old = openWorld({}, openDb(path));
    const { id } = await old.newApp();
    const { secret, credential } = await old.newCredential(id);
    old.db.exec("DROP TABLE backend_log_intake");
    for (const column of ["log_level", "log_text"]) old.db.exec(`ALTER TABLE backend_credentials DROP COLUMN ${column}`);
    const before = old.db.prepare("SELECT * FROM backend_credentials").get();
    old.db.close();

    // Twice, because it happens on every start.
    openDb(path).close();
    const w = openWorld({}, openDb(path));
    expect(w.db.prepare("SELECT * FROM backend_credentials").get()).toMatchObject(before!);
    expect((await w.send(secret, request([span()]))).status).toBe(200);
    expect((await w.send(secret, logs([{}]), { path: "/v1/logs" })).status).toBe(403);
    const changed = await w.api(`/api/apps/${id}/backend-credentials/${credential.id}`, {
      method: "PATCH",
      body: { signals: ["logs"] },
    });
    expect(changed.body.credential.logs).toEqual({ minLevel: "warn", text: "template" });
    expect((await w.send(secret, logs([{}]), { path: "/v1/logs" })).status).toBe(200);
    w.db.close();
  });

  it("has the logs in a backup that asks for them", async () => {
    const path = join(dir, "pulso.db");
    const telemetry = join(dir, "pulso-telemetry.db");
    const w = openWorld({ telemetry: { path: telemetry } }, openDb(path));
    const { secret } = await w.newCredential((await w.newApp()).id, { signals: ["logs"] });
    await w.send(secret, logs([{}, {}]), { path: "/v1/logs" });
    const backup = createBackup(path, join(dir, "backups"), START + HOUR, undefined, telemetry);
    w.db.close();
    const restored = openTelemetry(backup.telemetry!.path!);
    expect(count({ telemetryDb: restored }, "backend_logs")).toBe(2);
    restored.close();
  });
});

it("takes the settings of the operator, and stops the server when one is wrong", () => {
  expect(parseLogConfig({})).toEqual({ enabled: true, logsPerMinute: 300_000, days: 3, megabytes: 1_024 });
  expect(
    parseLogConfig({ PULSO_LOGS: "off", PULSO_LOG_RECORDS_PER_MINUTE: "1000", PULSO_LOG_DAYS: "30", PULSO_LOG_MAX_MB: "500" }),
  ).toEqual({ enabled: false, logsPerMinute: 1_000, days: 30, megabytes: 500 });
  for (const [name, value] of [
    ["PULSO_LOGS", "yes"],
    ["PULSO_LOG_RECORDS_PER_MINUTE", "999"],
    ["PULSO_LOG_DAYS", "0"],
    ["PULSO_LOG_MAX_MB", "2GB"],
  ] as const)
    expect(() => parseLogConfig({ [name]: value })).toThrow(name);
});
