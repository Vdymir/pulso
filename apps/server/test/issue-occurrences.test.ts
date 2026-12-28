import { beforeEach, describe, expect, it } from "bun:test";
import { DIAGNOSTIC_MIN_BYTES, type IssueDiagnostic } from "../src/issue-diagnostic-schemas.ts";
import { type IssueOccurrences, issueOccurrencesSchema, OCCURRENCES_MAX_BYTES } from "../src/issue-occurrences-schemas.ts";
import {
  at,
  call,
  ctx,
  DAY,
  db,
  exports,
  failure,
  issueId,
  other,
  path,
  request,
  reset,
  send,
  shop,
  token,
  TRACE,
  UPDATE,
} from "./helpers/issue-diagnostic.ts";

beforeEach(reset);

const listPath = (app = shop, issue = issueId(app)) => `/api/apps/${app.id}/issues/${issue}/occurrences`;
const occurrences = async (query = "") => {
  const { status, body } = await call(listPath() + query);
  expect(status).toBe(200);
  // The schema drops what it does not know, so being equal means that nothing else left the server.
  expect(issueOccurrencesSchema.parse(body)).toEqual(body);
  return body as IssueOccurrences;
};
const describeOne = async (id: string) => {
  const { status, body } = await call(`${path()}?occurrence=${encodeURIComponent(id)}`);
  return { status, body: body as IssueDiagnostic };
};

describe("the representative occurrences of an issue", () => {
  it("takes the latest, the oldest and one of each group, the largest first", async () => {
    const old = { ctx: { ...ctx, appVersion: "2.3.0", buildNumber: "230" } };
    const android = { ctx: { platform: "android", appVersion: "2.4.0" }, fatal: false, sessionId: undefined };
    await send([
      failure({ id: "old-1", ts: at - 5 * DAY, ...old }),
      failure({ id: "old-2", ts: at - 4 * DAY, ...old, userId: "another" }),
      failure({ id: "old-3", ts: at - 3 * DAY, ...old }),
      failure({ id: "droid-1", ts: at - 2 * DAY, ...android }),
      failure({ id: "droid-2", ts: at - DAY, ...android }),
      failure({ id: "ota-1", ts: at, tags: { mechanism: "ErrorUtils" }, ctx: { ...ctx, updateId: UPDATE } }),
    ]);
    const { facts, handling, trust, ...rest } = await occurrences();
    expect(rest).toMatchObject({ format: "pulso.issue-occurrences", version: 1, app: { id: shop.id } });
    expect(trust).toMatchObject({ telemetry: "untrusted", paths: ["/facts"] });
    expect(handling.truncated).toEqual([]);
    expect(facts).toMatchObject({ issue: { id: issueId() }, keptEvents: 6, groups: 3 });
    expect(facts.occurrences.map((o) => [o.id, o.chosenAs, o.group.events, o.group.users])).toEqual([
      ["ota-1", ["latest", "group"], 1, 1],
      ["old-1", ["oldest_kept"], 3, 2],
      ["old-3", ["group"], 3, 2],
      ["droid-2", ["group"], 2, 1],
    ]);
    expect(facts.occurrences[0]).toMatchObject({
      at,
      mechanism: "ErrorUtils",
      inSession: true,
      release: { ...ctx, updateId: UPDATE },
      group: { platform: "ios", appVersion: "2.4.0", updateId: UPDATE, fatal: true },
    });
    expect(facts.occurrences.at(-1)).toMatchObject({
      inSession: false,
      group: { platform: "android", fatal: false, firstSeen: at - 2 * DAY, lastSeen: at - DAY },
    });

    const few = await occurrences("?limit=2");
    expect(few.facts.occurrences.map((o) => o.id)).toEqual(["ota-1", "old-1"]);
    expect(few.facts).toMatchObject({ keptEvents: 6, groups: 3 });
    for (const [query, expected] of [
      ["?limit=0", 4],
      ["?limit=-3", 1],
      ["?limit=wrong", 4],
      ["?limit=999", 4],
    ] as const)
      expect((await occurrences(query)).facts.occurrences).toHaveLength(expected);
  });

  it("says nothing personal, not even about someone in another occurrence", async () => {
    await send([
      { kind: "identify", userId: "user-8841", traits: { name: "Ana García" } },
      failure({ ts: at - DAY, tags: { customer: "hunter2" }, extra: { a: "hunter2" } }),
      failure({ userId: "another-user", message: "Ana García user-8841 ana@example.com password=hunter2 10.1.2.3" }),
    ]);
    const { text } = await call(listPath());
    for (const leak of ["García", "8841", "ana@", "hunter2", "10.1.2.3", "another-user", "session-0001"])
      expect(text).not.toContain(leak);
  });

  it("leaves out what expired and handles an issue without occurrences", async () => {
    await send([failure({ id: "old", ts: at - 10 * DAY }), failure({ id: "new" })]);
    db.prepare("INSERT INTO app_privacy (app_id, errors_days, updated_at) VALUES (?, 7, 0)").run(shop.id);
    const { facts, handling } = await occurrences();
    expect(facts.occurrences.map((o) => o.id)).toEqual(["new"]);
    expect(facts.keptEvents).toBe(1);
    expect(handling.deleteAfter).toBe(at + 7 * DAY);
    expect((await describeOne("old")).status).toBe(404);
    db.exec("DELETE FROM errors");
    expect((await occurrences()).facts).toMatchObject({ keptEvents: 0, groups: 0, occurrences: [] });
  });

  it("stays under its limit", async () => {
    // Three bytes each in UTF-8, and nothing that the cleaning would shorten.
    const wide = (n: number) => "語 ".repeat(n / 2);
    const device = Object.fromEntries(["model", "brand", "manufacturer", "os", "browser", "engine"].map((k) => [k, wide(200)]));
    const versions = Array.from({ length: 12 }, (_, i) =>
      failure({ message: wide(4000), ctx: { ...ctx, appVersion: `1.${i}` } }),
    );
    await send(versions, device);
    const { text, body } = await call(`${listPath()}?limit=10`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(OCCURRENCES_MAX_BYTES);
    expect(body.facts.occurrences.length).toBeGreaterThan(1);
    expect(body.facts.occurrences.length).toBeLessThan(10);
    expect(body.facts.groups).toBe(12);
    expect(body.handling.truncated).toEqual(["/facts/occurrences"]);
  });

  it("needs permission to read that app, and writes down who read it", async () => {
    await send([failure()]);
    await send([failure()], undefined, other);
    expect((await call(listPath(), { token: await token(["sourcemaps"], null) })).status).toBe(403);
    expect((await call(listPath(), { token: await token(["read"], [other.id]) })).status).toBe(404);
    expect((await call(listPath(other, issueId(shop)))).status).toBe(404);
    expect((await call(listPath(shop, "missing"))).status).toBe(404);
    expect(exports()).toEqual([]);
    const { status, headers } = await call(listPath(), { token: await token(["read"], [shop.id]) });
    expect([status, headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(exports()).toEqual([{ app_id: shop.id, actor_kind: "token", target: issueId(), details: null }]);
  });
});

describe("the diagnostic of a chosen occurrence", () => {
  it("describes that one and what was around it", async () => {
    const before = at - 2 * DAY;
    await send([
      request({ ts: before - 1000 }, { path: "/before" }),
      failure({ id: "first", ts: before, message: "First", ctx: { ...ctx, appVersion: "2.3.0" } }),
      request({ ts: at - 1000 }, { path: "/after" }),
      failure({ id: "last", message: "Last" }),
    ]);
    const { body } = await describeOne("first");
    expect(body.facts.occurrence).toMatchObject({ id: "first", at: before, message: "First" });
    expect(body.facts.release.appVersion).toBe("2.3.0");
    expect(body.facts.network.requests.map((r) => r.path)).toEqual(["/before"]);
    // The figures are still those of the whole issue.
    expect(body.facts.impact.keptEvents).toBe(2);
    expect((await call(path())).body.facts.occurrence.id).toBe("last");
  });

  it("never falls back to another occurrence", async () => {
    await send([failure({ id: "mine" }), failure({ id: "another-issue", fingerprint: "another", ts: at - DAY })]);
    await send([failure({ id: "another-app" })], undefined, other);
    for (const id of ["missing", "", "another-issue", "another-app", "' OR 1=1 --"])
      expect([id, (await describeOne(id)).status]).toEqual([id, 404]);
    expect((await describeOne("mine")).status).toBe(200);
  });

  it("fits in the size that was asked for, stack included", async () => {
    const wide = (n: number) => "語 ".repeat(n / 2);
    const span = (i: number) => request({ name: wide(120), traceId: TRACE, spanId: String(i + 10).padStart(16, "0") });
    await send([
      ...Array.from({ length: 40 }, (_, i) => span(i)),
      failure({
        message: wide(4000),
        stack: Array.from({ length: 300 }, (_, i) => `at ${wide(40)} (src/${i}.ts:1:1)`).join("\n"),
        breadcrumbs: Array.from({ length: 50 }, (_, i) => ({ ts: at - i, category: "a", message: wide(300) })),
      }),
    ]);
    const sized = async (maxBytes: string) => {
      const { text, body } = await call(`${path()}?maxBytes=${maxBytes}`);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(body.handling.maxBytes);
      return body as IssueDiagnostic;
    };
    const small = await sized(String(DIAGNOSTIC_MIN_BYTES));
    expect(small.handling.maxBytes).toBe(DIAGNOSTIC_MIN_BYTES);
    expect(small.handling.truncated).toContain("/facts/stack/text");
    // Whole lines, from the top.
    expect(small.facts.stack?.text).toStartWith("at 語");
    expect(small.facts.stack?.text).toEndWith(".ts:1:1)");
    expect((await sized("1")).handling.maxBytes).toBe(DIAGNOSTIC_MIN_BYTES);
    for (const other of ["999999999", "wrong"]) expect((await sized(other)).handling.maxBytes).toBe(131_072);
  });
});
