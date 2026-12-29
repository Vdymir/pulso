// What the diagnostic package of an issue and the impact of an incident say about the backends behind failed requests.
import { beforeEach, describe, expect, it } from "bun:test";
import type { DB } from "../src/db.ts";
import { HOST, MINUTE, world } from "./helpers/incident-impact.ts";
import { at, diagnostic, failure, request, reset, send, server, shop, TRACE } from "./helpers/issue-diagnostic.ts";

const SPAN = "c0f067aa0ba902b7";
const blob = (id: string) => Buffer.from(id, "hex");
/** A span of a backend right under one of the app, or none, only so that the app has a backend. */
const store = (
  to: DB,
  appId: string,
  under: { trace: string; parent: string } | null,
  more: { name?: string; startMs?: number } = {},
) => {
  const { name = "POST /orders", startMs = 0 } = more;
  to.prepare(
    `INSERT INTO backend_sources (app_id, environment, service, first_seen, last_seen) VALUES (?, 'production', 'checkout', 0, 0)
     ON CONFLICT DO NOTHING`,
  ).run(appId);
  const { source } = to.prepare("SELECT id source FROM backend_sources WHERE app_id = ?").get(appId) as { source: number };
  if (!under) return;
  const { operation } = to
    .prepare(
      `INSERT INTO backend_operations (source_id, kind, name, last_seen) VALUES (?, 2, ?, 0)
       ON CONFLICT DO UPDATE SET last_seen = 0 RETURNING id operation`,
    )
    .get(source, name) as { operation: number };
  to.prepare(
    `INSERT INTO backend_spans (source_id, operation_id, trace_id, span_id, parent_id, start_us, duration_us, error, entry, received_at)
     VALUES (?, ?, ?, randomblob(8), ?, ?, 84200, 1, 1, 0)`,
  ).run(source, operation, blob(under.trace), blob(under.parent), startMs * 1_000);
};

describe("a diagnostic package", () => {
  beforeEach(reset);
  const requests = async () => (await diagnostic()).facts.network.requests;

  it("does not change for an app without context or backends", async () => {
    await send([request({ traceId: TRACE, spanId: SPAN }), failure()]);
    const [only] = await requests();
    expect(only).not.toHaveProperty("propagated");
    expect(only).not.toHaveProperty("backend");
  });

  it("says what the backend sent about each request, with its text cleaned, and null when nothing came", async () => {
    await send([
      request({ traceId: TRACE, spanId: SPAN, propagated: true }),
      request({ traceId: TRACE, spanId: SPAN.replace("c", "d"), propagated: false, ts: at - 1_000 }),
      failure(),
    ]);
    store(server.telemetryDb()!, shop.id, { trace: TRACE, parent: SPAN }, { name: "GET /people/ana@example.com" });
    const [without, reached] = await requests();
    expect(without).toMatchObject({ propagated: false, backend: null });
    expect(reached).toMatchObject({
      propagated: true,
      backend: { services: ["checkout"], durationMs: 84.2, spans: 1, error: true },
    });
    expect(reached!.backend!.operation).not.toContain("ana@example.com");
  });
});

describe("the impact of an incident", () => {
  const failing = async () => {
    const w = await world();
    await w.telemetry({ requests: [{ host: HOST, pathPrefix: null }] });
    w.before(6);
    w.day(0, { service: 0.5 });
    const failed = w.db
      .prepare(
        "SELECT id, trace_id trace, span_id parent FROM perf WHERE status = 'error' AND trace_id IS NOT NULL ORDER BY rowid",
      )
      .all() as { id: string; trace: string; parent: string }[];
    expect(failed).toHaveLength(30);
    w.clock.now = w.start + w.lasts + 60 * MINUTE;
    return Object.assign(w, { failed, down: w.incident() });
  };

  it("counts the failed requests that reached a backend, and changes no level", async () => {
    const w = await failing();
    const before = await w.impact(w.down);
    expect(before.reach).toBeNull();
    for (const [i, { id, ...under }] of w.failed.entries()) {
      if (i < 12) store(w.app.telemetryDb()!, w.appId, under);
      w.db.prepare("UPDATE perf SET propagated = ? WHERE id = ?").run(i < 20 ? 1 : i < 25 ? 0 : null, id);
    }
    const after = await w.impact(w.down);
    expect(after.reach).toEqual({ failed: 30, reached: 12, notReceived: 8, noContext: 5, unknown: 5, notChecked: 0 });
    expect({ ...after, reach: before.reach }).toEqual(before);
    // The spans of the backends may have expired by then.
    w.clock.now = w.start + 8 * 86_400_000;
    expect((await w.impact(w.down)).reach).toBeNull();
  });
});
