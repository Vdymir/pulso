// Without the file of the telemetry the apps go on, and what is only about the backends says why and what to do.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the tests damage real files.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { openTelemetry, telemetryPath } from "../src/telemetry-file.ts";
import { lostTelemetryAt, noticeLostTelemetry } from "../src/telemetry-lost.ts";
import { createThreadWriter } from "../src/telemetry-writer.ts";
import { DEFAULT_BACKEND, DEFAULT_LOGS } from "../src/backend-limits.ts";
import { BOTH, logs } from "./helpers/otlp-logs.ts";
import { openWorld, request, span, START, traceId } from "./helpers/otlp.ts";
import { nowMillis } from "../src/util.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pulso-telemetry-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("is next to the database, or where the operator says", () => {
  expect(telemetryPath({}, "/data/pulso.db")).toBe("/data/pulso-telemetry.db");
  expect(telemetryPath({}, "/data/other.sqlite")).toBe("/data/other-telemetry.db");
  expect(telemetryPath({}, "/data/plain")).toBe("/data/plain-telemetry.db");
  expect(telemetryPath({ PULSO_TELEMETRY_PATH: " /disk/t.db " }, "/data/pulso.db")).toBe("/disk/t.db");
  expect(() => telemetryPath({ PULSO_TELEMETRY_PATH: "/data/../data/pulso.db" }, "/data/pulso.db")).toThrow("different files");
});

describe("a file that cannot be used", () => {
  const TRACE = traceId(1);
  /** An app with a person whose request reached a backend, before the file broke. */
  const world = async (path: string) => {
    const w = openWorld({ telemetry: { path } }, openDb(join(dir, "pulso.db")));
    const { id, publicKey } = await w.newApp();
    const { secret } = await w.newCredential(id, { signals: BOTH });
    const event = {
      id: "e1",
      kind: "perf",
      name: "http.request",
      ts: START,
      value: 5,
      unit: "ms",
      traceId: TRACE,
      spanId: "c".repeat(16),
    };
    const ingest = (userId: string, n = "e1") =>
      w.app.request(`/v1/ingest?key=${publicKey}`, {
        method: "POST",
        body: JSON.stringify({ events: [{ ...event, id: n, anonymousId: "a", userId }] }),
      });
    const erase = () => w.api(`/api/apps/${id}/users/maria`, { method: "DELETE", body: { confirm: "maria" } });
    return Object.assign(w, { id, secret, ingest, erase, base: `/api/apps/${id}` });
  };

  const works = async (w: Awaited<ReturnType<typeof world>>, problem: string) => {
    expect((await w.ingest("maria")).status).toBe(200);
    for (const path of ["overview", "users/maria", `users/maria/sessions`, "backend-telemetry"])
      expect((await w.api(`${w.base}/${path}`)).status).toBe(200);
    const answer = await w.send(w.secret, request([span({ trace: TRACE, parent: "c".repeat(16) })]));
    expect(answer.status).toBe(503);
    expect(Number(answer.headers.get("retry-after"))).toBeGreaterThanOrEqual(30);
    for (const path of [
      "backend-traces",
      "backend-operations",
      `backend-traces/${TRACE}`,
      "backend-logs",
      "backend-log-groups",
    ]) {
      const { status, body } = await w.api(`${w.base}/${path}`);
      expect([path, status]).toEqual([path, 503]);
      expect(body.detail.length).toBeGreaterThan(20);
    }
    const { telemetry, week } = (await w.api(`${w.base}/backend-telemetry`)).body;
    expect(telemetry).toEqual({ problem, moving: null });
    expect(week.refused).toEqual({ unavailable: 1 });
    const joined = await w.api(`${w.base}/distributed-traces/${TRACE}`);
    expect(joined.body.requests[0].backend).toMatchObject({ state: "not_received", reasons: ["context_unknown", "unavailable"] });
  };

  it("because its folder is not there, which nobody creates", async () => {
    const folder = join(dir, "disk");
    const w = await world(join(folder, "t.db"));
    await works(w, "no_folder");
    expect(existsSync(folder)).toBe(false);
    // Nothing was ever there, so there is nothing of them to look for.
    expect((await w.erase()).status).toBe(204);
    w.db.close();
  });

  it("because it is damaged, and it is left as it is", async () => {
    const path = join(dir, "t.db");
    writeFileSync(path, "not a database ".repeat(1_000));
    const damaged = readFileSync(path, "utf8");
    const w = await world(path);
    await works(w, "corrupt");
    expect(readFileSync(path, "utf8")).toBe(damaged);
    w.db.close();
  });

  it("does not erase a person when it may have something of theirs, and says so in their export", async () => {
    const folder = join(dir, "disk");
    mkdirSync(folder);
    const first = await world(join(folder, "t.db"));
    await first.ingest("maria");
    await first.send(first.secret, request([span({ trace: TRACE, parent: "c".repeat(16) })]));
    const exported = (await first.api(`${first.base}/users/maria/export`)).body;
    expect(exported.backendSpans.spans).toHaveLength(1);
    expect(exported.backendTelemetry).toBeUndefined();
    first.telemetryDb.close();
    first.db.close();

    const w = openWorld({ telemetry: { path: join(dir, "gone", "t.db") } }, openDb(join(dir, "pulso.db")));
    const erased = await w.api(`${first.base}/users/maria`, { method: "DELETE", body: { confirm: "maria" } });
    expect(erased).toMatchObject({ status: 503, body: { detail: expect.stringContaining("PULSO_TELEMETRY_PATH") } });
    expect((await w.api(`${first.base}/users/maria/export`)).body).toMatchObject({
      performance: [{}],
      backendTelemetry: { complete: false, detail: expect.stringContaining("PULSO_TELEMETRY_PATH") },
    });
    // An app goes all the same, and its spans when the file is back.
    expect((await w.api(first.base, { method: "DELETE" })).status).toBe(204);
    expect((await w.api("/api/apps")).body).toEqual([]);
    expect(w.app.erasures!.pending()).toBe(1);
    expect(await Effect.runPromise(w.app.erasures!.resume)).toBe(0);
    w.db.close();

    const back = openWorld({ telemetry: { path: join(folder, "t.db") } }, openDb(join(dir, "pulso.db")));
    expect(back.rows()).toHaveLength(1);
    expect(await Effect.runPromise(back.app.erasures!.resume)).toBe(1);
    expect(back.rows()).toHaveLength(0);
    expect(back.telemetryDb.prepare("SELECT COUNT(*) n FROM backend_sources").get()).toEqual({ n: 0 });
    expect(back.app.erasures!.pending()).toBe(0);
    back.db.close();
  });

  it("notices one that was there and is not now", async () => {
    const path = join(dir, "t.db");
    const db = openDb(join(dir, "pulso.db"));
    expect(noticeLostTelemetry(db, path, 1_000)).toBe(false);
    const w = openWorld({ telemetry: { path } }, db);
    const { secret } = await w.newCredential((await w.newApp()).id);
    await w.send(secret, request([span()]));
    expect(noticeLostTelemetry(db, path, 1_000)).toBe(false);
    w.telemetryDb.close();
    rmSync(path);
    expect(noticeLostTelemetry(db, join(dir, "no", "t.db"), 1_000)).toBe(false);
    expect(noticeLostTelemetry(db, path, 1_000)).toBe(true);
    expect(lostTelemetryAt(db, 2_000)).toBe(1_000);
    expect(lostTelemetryAt(db, 1_000 + 8 * 86_400_000)).toBeNull();
    db.close();
  });
});

it("leaves the work to a thread, and reads what it wrote", async () => {
  const [dbPath, path] = [join(dir, "pulso.db"), join(dir, "t.db")];
  const db = openDb(dbPath);
  const writer = createThreadWriter({ dbPath, path, backend: DEFAULT_BACKEND, backendLogs: DEFAULT_LOGS, reserveBytes: 0 });
  // The thread has the real clock, and the spans of these tests a fixed one: what it answers is what matters here.
  const w = openWorldOfThread(db, path, writer);
  const { id } = await w.newApp();
  const { secret } = await w.newCredential(id, { signals: BOTH });
  const now = BigInt(nowMillis()) * 1_000_000n;
  const sent = await w.send(secret, request([span({ startNano: now - 5_000_000n, endNano: now })]), { gzip: true });
  expect(sent).toMatchObject({ status: 200, rejected: null });
  expect((await w.send(secret, new Uint8Array([10, 200]))).status).toBe(400);
  expect((await w.send(secret, logs([{ at: null }]), { path: "/v1/logs" })).status).toBe(200);
  const { sources, telemetry, logs: ofLogs } = (await w.api(`/api/apps/${id}/backend-telemetry`)).body;
  expect(sources).toMatchObject([{ service: "shop", spans: 1 }]);
  expect(ofLogs.sources).toMatchObject([{ service: "shop", logs: 1 }]);
  expect(telemetry).toEqual({ problem: null, moving: null });
  expect((await w.api(`/api/apps/${id}`, { method: "DELETE" })).status).toBe(204);
  const reader = openTelemetry(path);
  expect(reader.prepare("SELECT COUNT(*) n FROM backend_spans").get()).toEqual({ n: 0 });
  reader.close();
  writer.close();
  expect((await w.api("/api/apps")).status).toBe(200);
  db.close();
});
const openWorldOfThread = (db: ReturnType<typeof openDb>, path: string, writer: ReturnType<typeof createThreadWriter>) =>
  openWorld({ telemetry: { path, writer }, now: Date.now }, db);
