import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { DIAGNOSTIC_MAX_BYTES, type IssueDiagnostic } from "../src/issue-diagnostic-schemas.ts";
import type { HeavyRequest } from "../src/queries.ts";
import {
  ADMIN,
  DAY,
  TRACE,
  db,
  server,
  shop,
  other,
  at,
  ctx,
  call,
  send,
  failure,
  request,
  issueId,
  path,
  diagnostic,
  token,
  exports,
  reset,
} from "./helpers/issue-diagnostic.ts";

beforeEach(reset);

describe("the diagnostic package of an issue", () => {
  it("tells what was recorded about the latest occurrence", async () => {
    await send([failure({ ts: at - 2 * DAY, userId: "someone-else", sessionId: "s0", fatal: false })]);
    await send(
      [
        request({ ts: at - 2000 }),
        failure({ tags: { mechanism: "ErrorUtils" }, breadcrumbs: [{ ts: at - 500, category: "navigation", message: "/cart" }] }),
      ],
      { model: "iPhone17,1", os: "18.1" },
    );
    const { facts, ...rest } = await diagnostic();
    expect(rest).toMatchObject({ format: "pulso.issue-diagnostic", version: 1, app: { id: shop.id } });
    expect(rest.trust).toMatchObject({ telemetry: "untrusted", paths: ["/facts", "/inferences"] });
    expect(rest.reproduction).toEqual({ confirmed: false, evidence: [] });
    expect(facts.issue).toMatchObject({ id: issueId(), type: "TypeError", status: "open" });
    expect(facts.issue.fingerprint).toMatch(/^[0-9a-f]{40}$/);
    expect(facts.occurrence).toMatchObject({ at, message: "Cannot read total", fatal: true, mechanism: "ErrorUtils" });
    expect(facts.stack).toMatchObject({ status: "raw", resolvedWith: null });
    expect(facts.breadcrumbs).toEqual([{ beforeMs: 500, category: "navigation", message: "/cart" }]);
    expect(facts.device).toEqual({ model: "iPhone17,1", os: "18.1" });
    expect(facts.release).toMatchObject({ ...ctx, releaseId: null, source: { status: "undeclared", commitSha: null } });
    expect(facts.impact).toMatchObject({ totalEvents: 2, totalFatal: 1, keptEvents: 2, users: 2, sessions: 2 });
    expect(facts.history.daily.map((d) => d.events)).toEqual([1, 1]);
    expect(facts.history.releases).toMatchObject([{ appVersion: "2.4.0", updateId: null, events: 2 }]);
  });

  it("keeps readings apart from facts, each with what it comes from", async () => {
    await send([request({ ts: at - 2000 }), request({ ts: at - 1000 }, { status: 200 }), failure()]);
    const { facts, inferences } = await diagnostic();
    expect(inferences.map(({ kind, value, basis }) => ({ kind, value, basis }))).toEqual([
      { kind: "culprit_frame", value: "at pay (app/screens/Checkout.tsx)", basis: ["/facts/stack/text"] },
      {
        kind: "failed_request_before_error",
        value: "POST api.example.com/orders → 500",
        basis: ["/facts/network/requests/0"],
      },
    ]);
    expect(inferences.every((i) => i.caveat.length > 0)).toBe(true);
    expect(facts.network.requests[0]).toMatchObject({ status: 500, startedBeforeMs: 2120, durationMs: 120 });
  });

  it("resolves the stack with source maps", async () => {
    const map = { version: 3, sources: ["/Users/hunter2/shop/src/pay.ts"], names: [], mappings: "AAAA", file: "index.js" };
    db.prepare("INSERT INTO source_maps VALUES (?, '2.4.0', 'ios', 'index.js', ?)").run(shop.id, JSON.stringify(map));
    await send([failure({ stack: "TypeError: x\n    at pay (index.js:1:1)\n    at run (vendor.js:1:1)" })]);
    const { stack } = (await diagnostic()).facts;
    expect(stack).toMatchObject({ status: "partial", resolvedWith: "source_map" });
    expect(stack?.text).toContain("/Users/[user]/shop/src/pay.ts:1:1");
  });

  it("says why a native stack was not resolved", async () => {
    const uuid = "7240C87C-8BC8-3118-B7EA-C4EDE7C9382A";
    await send([failure({ stack: `Crash\n  at Shop + 0x4b4 {${uuid}}`, sessionId: undefined })]);
    const { facts } = await diagnostic();
    expect(facts.stack).toMatchObject({ status: "raw", resolvedWith: null, reason: "missing_debug_files" });
    expect(facts.stack?.text).toContain(uuid);
    // Reported without a session, so nothing says which requests came before it.
    expect(facts.network).toEqual({ status: "no_session", requests: [] });
    expect(facts.traces).toEqual({ status: "no_session", items: [] });
    // As the server keeps it once the debug files are there.
    const stack = "Crash\n  at Cart.total() (Cart.swift:12) in Shop + 0x4b4\n  at libdyld.dylib + 0x10";
    const result = JSON.stringify({ kind: "dsym", status: "partial", stack, missing: [`libdyld.dylib ${uuid}`] });
    db.prepare("INSERT OR REPLACE INTO symbolications SELECT app_id, id, ?, 0 FROM errors").run(result);
    const resolved = await diagnostic();
    expect(resolved.facts.stack).toEqual({
      text: stack,
      status: "partial",
      resolvedWith: "dsym",
      reason: null,
      missing: [`libdyld.dylib ${uuid}`],
    });
    expect(resolved.inferences[0]?.value).toBe("at Cart.total() (Cart.swift) in Shop + 0x4b4");
  });

  it("only takes requests and traces of the same person, session and time", async () => {
    let spans = 0;
    const span = (name: string, over: Record<string, unknown> = {}) =>
      request({
        name,
        traceId: TRACE,
        spanId: (++spans).toString(16).padStart(16, "0"),
        ...over,
      });
    await send([
      request({ ts: at - 10 * 60_000 }, { path: "/too-early" }),
      request({ ts: at + 5000, value: 10 }, { path: "/later" }),
      request({ sessionId: "session-0002" }, { path: "/another-session" }),
      request({ userId: "someone-else" }, { path: "/another-person" }),
      span("checkout", { ts: at + 1000, value: 3000 }),
      span("http.request", { ts: at - 100 }),
      failure(),
    ]);
    const { facts, inferences } = await diagnostic();
    expect(facts.network.requests.map((r) => r.path)).toEqual(["/orders"]);
    expect(facts.traces.items).toMatchObject([
      { traceId: TRACE, runningAtError: true, spanCount: 2, spans: [{ name: "checkout" }, { http: { path: "/orders" } }] },
    ]);
    expect(inferences).toContainEqual(expect.objectContaining({ kind: "trace_running_at_error", value: TRACE }));
  });

  it("answers for an issue whose occurrences are gone", async () => {
    await send([failure()]);
    db.exec("DELETE FROM errors");
    const { facts } = await diagnostic();
    expect(facts).toMatchObject({ occurrence: null, stack: null, breadcrumbs: [], impact: { totalEvents: 1, keptEvents: 0 } });
  });
});

describe("privacy", () => {
  const SECRET = "hunter2";
  /** Every place that a client can write to, with something that must not leave. */
  const leaky = async () => {
    await send(
      [
        { kind: "identify", userId: "user-8841", anonymousId: "anon-55501", traits: { profile: { name: "Ana García" } } },
        request({}, { path: `/users/ana@example.com?token=${SECRET}`, body: SECRET, requestBody: SECRET, headers: SECRET }),
        request(
          { name: "checkout", traceId: TRACE, spanId: "b".repeat(16), value: 5000 },
          { body: SECRET, sql: SECRET, path: `/${SECRET}` },
        ),
        failure({
          type: "Error for ana@example.com",
          message: `No cart for user-8841 (Ana García), password=${SECRET}, from 192.168.10.24`,
          stack: `Error: anon-55501\n    at pay (https://${SECRET}@example.invalid/a.js?key=${SECRET}:1:2)`,
          tags: { mechanism: "onerror", customer: SECRET, [SECRET]: "x" },
          extra: { cart: { nested: [{ deep: SECRET }] }, note: "Ana García" },
          breadcrumbs: [
            {
              ts: at,
              category: "http",
              message: `POST api.example.com/orders/99120 {"password":"${SECRET}"}`,
              data: { method: "POST", url: `https://a.example.com/x?y=${SECRET}`, body: { a: SECRET }, response: SECRET },
            },
          ],
        }),
      ],
      { model: "iPhone17,1", name: "iPhone de Ana García", deviceName: SECRET, extra: { deep: SECRET } },
    );
    return (await call(path())).text;
  };
  const LEAKS = [SECRET, "ana@", "García", "8841", "55501", "session-0001", "192.168", "99120"];

  it.each([true, false])("lets nothing personal or secret out, with scrubbing at ingest %p", async (scrub) => {
    const { body } = await call(`/api/apps/${shop.id}/privacy`);
    const { lastSweepAt: _, ...settings } = body;
    expect((await call(`/api/apps/${shop.id}/privacy`, { method: "PUT", body: { ...settings, scrub } })).status).toBe(200);
    const text = await leaky();
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    const { facts, handling } = await diagnostic();
    expect(handling.omitted).toEqual({ tags: 2, extra: 2, device: 3, breadcrumbData: 2 });
    expect(facts.breadcrumbs[0]?.data).toEqual({ method: "POST", url: "https://a.example.com/x" });
    expect(facts.network.requests).toMatchObject([{ method: "POST", host: "api.example.com", path: "/users/:id" }]);
    expect(facts.traces.items[0]?.spans[0]).not.toHaveProperty("http");
    expect(facts.occurrence?.message).toStartWith("No cart for [user] ([user])");
  });

  it("uses the extra keys that the app redacts", async () => {
    const settings = { scrub: false, scrubKeys: ["loyalty"], retention: {} as Record<string, null> };
    for (const key of ["analyticsDays", "errorsDays", "feedbackDays", "screenshotDays", "revenueDays"])
      settings.retention[key] = null;
    await call(`/api/apps/${shop.id}/privacy`, { method: "PUT", body: settings });
    await send([failure({ message: "loyaltyCard=12-34 rejected" })]);
    expect((await diagnostic()).facts.occurrence?.message).toBe("loyaltyCard=[redacted]");
  });

  it("leaves out what already expired, and says until when to keep a copy", async () => {
    await send([failure()]);
    const { handling, generatedAt } = await diagnostic();
    expect(handling.deleteAfter).toBe(generatedAt + 30 * DAY);
    const retention = (errors: number, analytics: number | null) =>
      db
        .prepare("INSERT OR REPLACE INTO app_privacy (app_id, errors_days, analytics_days, updated_at) VALUES (?, ?, ?, 0)")
        .run(shop.id, errors, analytics);
    retention(7, null);
    expect((await diagnostic()).handling.deleteAfter).toBe(at + 7 * DAY);
    // The sweep has not run yet.
    db.prepare("UPDATE errors SET ts = ?").run(at - 8 * DAY);
    expect((await diagnostic()).facts).toMatchObject({ occurrence: null, impact: { keptEvents: 0 }, history: { daily: [] } });
  });
});

describe("size", () => {
  it("stays under the limit and says what was cut", async () => {
    // Three bytes each in UTF-8, and nothing that the cleaning would shorten.
    const wide = (n: number) => "語 ".repeat(n / 2);
    const span = (i: number, trace: number) =>
      request({ name: wide(120), traceId: String(trace).repeat(32), spanId: String(i + 10).padStart(16, "0"), value: 1000 }, {});
    await send([
      ...Array.from({ length: 30 }, (_, i) => request({ ts: at - i })),
      ...[1, 2, 3, 4].flatMap((trace) => Array.from({ length: 40 }, (_, i) => span(i, trace))),
      failure({
        message: wide(4000),
        stack: wide(32_000),
        breadcrumbs: Array.from({ length: 100 }, (_, i) => ({
          ts: at - 100 + i,
          category: wide(40),
          message: wide(300),
          data: Object.fromEntries(["from", "to", "route", "screen", "action", "state"].map((key) => [key, wide(400)])),
        })),
      }),
    ]);
    const { text } = await call(path());
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(DIAGNOSTIC_MAX_BYTES);
    const { facts, handling, inferences } = await diagnostic();
    expect(handling.truncated.toSorted()).toEqual([
      "/facts/breadcrumbs",
      "/facts/network/requests",
      "/facts/occurrence/message",
      "/facts/stack/text",
      "/facts/traces/items",
    ]);
    // The last ones are closest to the error.
    expect(facts.breadcrumbs.at(-1)?.beforeMs).toBe(1);
    for (const { basis } of inferences)
      for (const pointer of basis)
        expect(
          pointer
            .slice(1)
            .split("/")
            .reduce((value: any, key) => value?.[key], { facts }),
        ).toBeDefined();
  });
});

describe("access", () => {
  beforeEach(() => send([failure()]));

  it("needs permission to read that app, and an issue of it", async () => {
    await send([failure()], undefined, other);
    expect((await server.request(path())).status).toBe(401);
    expect((await call(path(), { token: await token(["sourcemaps"], null) })).status).toBe(403);
    expect((await call(path(), { token: await token(["read"], [other.id]) })).status).toBe(404);
    expect((await call(path(other, issueId(shop)))).status).toBe(404);
    expect((await call(path(shop, "missing"))).status).toBe(404);
    expect((await call("/api/apps/missing/issues/missing/diagnostic")).status).toBe(404);
    expect(exports()).toEqual([]);
    expect((await call(path(), { token: await token(["read"], [shop.id]) })).status).toBe(200);
  });

  it("is written down with who took it and nothing of what it says", async () => {
    const { headers } = await call(path(), { token: await token(["read"], [shop.id]) });
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("content-disposition")).toBe(`attachment; filename="pulso-diagnostic-${shop.id}-${issueId()}.json"`);
    expect(exports()).toEqual([{ app_id: shop.id, actor_kind: "token", target: issueId(), details: null }]);
  });

  it("is answered by a query worker, with the stack that the server resolved", async () => {
    const seen: HeavyRequest[] = [];
    const queries = {
      run: (heavy: HeavyRequest) => {
        seen.push(heavy);
        return server.answer(heavy);
      },
    };
    const front = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", queries });
    const direct = await call(path());
    const response = await front.request(
      new Request(`http://localhost${path()}`, { headers: { authorization: `Bearer ${ADMIN}` } }),
    );
    expect(((await response.json()) as IssueDiagnostic).facts).toEqual(direct.body.facts);
    expect(seen).toHaveLength(1);
    // A worker cannot run the tools of native stacks, so the server does it first.
    const prepared = JSON.parse(new TextDecoder().decode(seen[0]!.body));
    expect(prepared).toEqual({ errorId: direct.body.facts.occurrence.id, native: null });
  });
});
