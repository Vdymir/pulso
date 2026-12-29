// Erasing touches two files, a little at a time. Wherever the server stops, the next start finishes, and never the other way
// around: what leads to the spans of a person goes after them.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests need real files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { createErasures } from "../src/erasures.ts";
import type { TelemetryWriter } from "../src/telemetry-writer.ts";
import { DEFAULT_BACKEND, DEFAULT_LOGS } from "../src/backend-limits.ts";
import { createInlineWriter } from "../src/telemetry-writer.ts";
import { BOTH, logs } from "./helpers/otlp-logs.ts";
import { openWorld, request, span, START, traceId } from "./helpers/otlp.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pulso-erase-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const phone = (n: number) => n.toString(16).padStart(16, "c");
/** 250 traces of a person, which are two pages, with a span and a log of a backend in each, and one of somebody else. */
const world = async () => {
  const path = join(dir, "pulso.db");
  const telemetry = join(dir, "t.db");
  const w = openWorld({ telemetry: { path: telemetry } }, openDb(path));
  const { id } = await w.newApp();
  const { secret } = await w.newCredential(id, { signals: BOTH });
  const insert = w.db.prepare(
    `INSERT INTO perf (id, app_id, ts, name, value, unit, user_key, trace_id, span_id) VALUES (?, ?, ?, 'http.request', 50, 'ms', ?, ?, ?)`,
  );
  const all = Array.from({ length: 251 }, (_, i) => i + 1);
  for (const n of all) insert.run(`p${n}`, id, START, n === 251 ? "luis" : "maria", traceId(n), phone(n));
  await w.send(secret, request(all.map((n) => span({ trace: traceId(n), parent: phone(n) }))));
  await w.send(secret, logs(all.map((n) => ({ trace: traceId(n), span: phone(n), body: "failed" }))), { path: "/v1/logs" });
  w.telemetryDb.close();
  w.db.close();
  /** Opens both files as a new start would. */
  const start = () => {
    const db = openDb(path);
    const writer = createInlineWriter({
      main: db,
      path: telemetry,
      backend: DEFAULT_BACKEND,
      backendLogs: DEFAULT_LOGS,
      now: () => START,
    });
    const count = (what: string) => (db.prepare(`SELECT COUNT(*) n FROM ${what}`).get() as { n: number }).n;
    const there = (what: string) => (writer.db()!.prepare(`SELECT COUNT(*) n FROM ${what}`).get() as { n: number }).n;
    const over = (telemetry: TelemetryWriter) =>
      createErasures(db, { telemetry, removeFiles: () => Effect.void, now: () => START });
    const close = () => {
      writer.close();
      db.close();
    };
    return { db, writer, count, there, over, close };
  };
  return { id, start };
};
/** The server dies when it is about to do its nth job there, or right after it. */
const dying = (writer: TelemetryWriter, at: number, after: boolean): TelemetryWriter => {
  let jobs = 0;
  return {
    ...writer,
    run: (job) =>
      Effect.suspend(() => {
        if (++jobs !== at) return writer.run(job);
        const died = Effect.die(new Error("stopped"));
        return after ? Effect.andThen(writer.run(job), died) : died;
      }),
  };
};
const linked = "backend_spans WHERE parent_id IS NOT NULL";
const pointing = "backend_logs WHERE trace_id IS NOT NULL";

describe("a stop in the middle of", () => {
  for (const [at, after] of [
    [1, false],
    [1, true],
    [2, false],
    [2, true],
  ] as const)
    it(`a person, ${after ? "after" : "before"} page ${at}, is finished by the next start`, async () => {
      const { id, start } = await world();
      const first = start();
      const { eraseUser } = first.over(dying(first.writer, at, after));
      await expect(Effect.runPromise(eraseUser(id, "maria"))).rejects.toThrow("stopped");
      // Nothing that is still linked there lost what leads to it.
      expect(first.count("perf WHERE user_key = 'maria'")).toBeGreaterThanOrEqual(first.there(linked) - 1);
      first.close();

      const next = start();
      const erasures = next.over(next.writer);
      expect(erasures.pending()).toBe(1);
      expect(await Effect.runPromise(erasures.resume)).toBe(1);
      expect([next.count("perf"), next.there(linked), next.there(pointing), erasures.pending()]).toEqual([1, 1, 1, 0]);
      expect(await Effect.runPromise(erasures.resume)).toBe(0);
      next.close();
    });

  for (const after of [false, true])
    it(`an app, ${after ? "after" : "before"} its telemetry, is finished by the next start`, async () => {
      const { id, start } = await world();
      const first = start();
      await expect(Effect.runPromise(first.over(dying(first.writer, 1, after)).eraseApp(id))).rejects.toThrow("stopped");
      // From the first moment nothing more arrives.
      expect(first.count("backend_credentials")).toBe(0);
      first.close();

      const next = start();
      expect(await Effect.runPromise(next.over(next.writer).resume)).toBe(1);
      expect([next.count("apps"), next.count("perf"), next.there("backend_spans"), next.there("backend_logs")]).toEqual([
        0, 0, 0, 0,
      ]);
      next.close();
    });
});

it("lets others work while a person is erased, and nobody takes it twice", async () => {
  const { id, start } = await world();
  const s = start();
  const erasures = s.over(s.writer);
  let turns = 0;
  let resumed = 0;
  await Effect.runPromise(
    Effect.all(
      [
        erasures.eraseUser(id, "maria"),
        Effect.gen(function* () {
          while (erasures.pending() > 0 || turns === 0) {
            turns++;
            yield* Effect.yieldNow;
            resumed += yield* erasures.resume;
          }
        }),
      ],
      { concurrency: "unbounded" },
    ),
  );
  expect(turns).toBeGreaterThan(5);
  expect(resumed).toBe(0);
  expect(s.there(linked)).toBe(1);
  s.close();
});
