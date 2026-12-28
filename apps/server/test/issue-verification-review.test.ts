import { beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import { call, db, issueId, other, send, shop, token } from "./helpers/issue-diagnostic.ts";
import { correct, fixes, ios, NEW, noon, now, OLD, start, use, verify } from "./helpers/issue-verification.ts";
import { tempDir } from "./helpers/native.ts";

let issue: string;
beforeEach(async () => {
  await start();
  issue = issueId();
  use({ ctx: NEW, from: 10, to: 1 });
});
const report = async (over: Record<string, unknown>, version = "2.4.1", build = "242") => {
  await send([
    {
      ...{ kind: "error", type: "TypeError", message: "Cannot read total", fatal: true, handled: false, ts: noon(5) },
      ...{ stack: "TypeError: x\n    at pay (app/screens/Checkout.tsx:41:9)", userId: "u1" },
      ctx: { platform: "ios", appVersion: version, buildNumber: build },
      ...over,
    },
  ]);
  const query = "SELECT id FROM issues ORDER BY rowid DESC LIMIT 1";
  return (db.prepare(query).get() as { id: string }).id;
};

describe("issues that may be the same one", () => {
  it("prevents a verification until somebody checks them, and joins nothing", async () => {
    // Without the `fingerprint` of the first one: the function has another name, in the same file.
    const renamed = await report({ stack: "TypeError: x\n    at payNow (app/screens/Checkout.tsx:55:1)" });
    const before = db.prepare("SELECT * FROM issues ORDER BY id").all();
    const { platforms, successors, pendingSuccessors } = await verify();
    expect(platforms[0]).toMatchObject({ state: "improved", blockers: ["possible_successors"], errorsWithFix: 0 });
    expect([pendingSuccessors, successors]).toEqual([
      1,
      [
        {
          ...{ issueId: renamed, type: "TypeError", message: "Cannot read total" },
          culprit: "at payNow (app/screens/Checkout.tsx)",
          ...{ matches: ["type", "message", "location"], platforms: ["ios"], firstSeen: noon(5), errors: 1, dismissed: false },
        },
      ],
    ]);
    expect((await correct({ revision: 0, dismissed: [renamed] })).body).toEqual({
      ...{ revision: 1, flows: [], dismissed: [renamed] },
    });
    expect((await verify()).successors[0]!.dismissed).toBe(true);
    expect((await ios()).state).toBe("verified");
    expect(db.prepare("SELECT * FROM issues ORDER BY id").all()).toEqual(before);
  });

  it("looks for the type, the message or the place, only in new issues of code with the fix", async () => {
    const place = "at pay (app/screens/Checkout.tsx:41:9)";
    const strange = { type: "RangeError", message: "Out of range", stack: "RangeError: x\n    at a (app/b.tsx:1:1)" };
    await report(strange);
    // Another version, and one that also happens in the code from before.
    await report({ message: "Only in the old one" }, "2.4.0", "241");
    await report({ message: "In both", ts: noon(12) }, "2.4.0", "241");
    await report({ message: "In both" });
    expect((await verify()).successors).toEqual([]);
    await report({ ...strange, stack: `RangeError: x\n    ${place}` });
    await report({ ...strange, message: "Cannot read total" });
    await report({ ...strange, type: "TypeError" });
    const { successors } = await verify();
    expect(successors.map((s) => s.matches.join()).sort()).toEqual(["location", "message", "type"]);
  });

  it("does not take offsets of a native build, or the only file of a bundle, for the same place", async () => {
    const set = (culprit: string) => db.prepare("UPDATE issues SET culprit = ? WHERE id = ?").run(culprit, issue);
    for (const [mine, stack] of [
      ["at Shop + 0x1a2b", "Fatal\nat Shop + 0x1a2b {AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA}"],
      ["pay@index.bundle", "RangeError: x\nother@index.bundle:1:2"],
    ] as const) {
      set(mine);
      await report({ type: "SIGABRT", message: `m ${mine}`, stack });
      expect([mine, (await verify()).successors]).toEqual([mine, []]);
    }
  });

  it("cleans the text of what it lists", async () => {
    await report({ message: "Cannot read ana@example.com at https://x.example/?token=abc", type: "TypeError" });
    const text = JSON.stringify((await verify()).successors);
    expect(text).not.toMatch(/ana@|token=abc/);
  });
});

describe("corrections", () => {
  const flows = [{ platform: "ios", kind: "screen", name: "Checkout" }];
  it("are kept for who read the current ones", async () => {
    expect(await correct({ revision: 0, flows })).toMatchObject({ status: 200, body: { revision: 1, flows } });
    expect(await correct({ revision: 0, flows })).toMatchObject({ status: 200, body: { revision: 1 } });
    expect(await correct({ revision: 0, flows: [] })).toMatchObject({ status: 409, body: { revision: 1 } });
    // What is not sent stays.
    expect(await correct({ revision: 1, dismissed: [] })).toMatchObject({ body: { revision: 1, flows } });
    expect(await correct({ revision: 1, flows: [] })).toMatchObject({ body: { revision: 2, flows: [] } });
    const audit = db.prepare("SELECT target, details FROM audit_log WHERE action = 'issue.fix.review' ORDER BY seq").all();
    // The name of a screen comes from the app, so it does not go to the audit log.
    expect(audit.map((x) => [x.target, JSON.parse(String(x.details))])).toEqual([
      [issue, { fixId: "pr-412", revision: 1, flows: ["ios"], dismissed: [] }],
      [issue, { fixId: "pr-412", revision: 2, flows: [], dismissed: [] }],
    ]);
  });

  it("refuses what is not exact", async () => {
    const flow = flows[0]!;
    for (const body of [
      {},
      { revision: 0 },
      { flows },
      { revision: -1, flows },
      { revision: 0, flows: [flow, flow] },
      { revision: 0, flows: [{ ...flow, kind: "tap" }] },
      { revision: 0, flows: [{ ...flow, name: " " }] },
      { revision: 0, flows, state: "verified" },
      { revision: 0, dismissed: Array.from({ length: 101 }, String) },
    ])
      expect([body, (await correct(body)).status]).toEqual([body, 400]);
    for (const id of [issue, "missing"]) expect((await correct({ revision: 0, dismissed: [id] })).status).toBe(409);
    expect((await verify()).review).toEqual({ revision: 0, flows: [], dismissed: [] });
  });

  it("need the write permission, and reading needs the read one, in the apps of the caller", async () => {
    const path = `${fixes()}/verification`;
    for (const [scope, reads, writes] of [
      ["read", 200, 403],
      ["write", 403, 200],
      ["manage", 403, 403],
      ["releases", 403, 403],
    ] as const) {
      const secret = await token([scope], [shop.id]);
      const statuses = [(await call(path, { token: secret })).status, (await correct({ revision: 0, flows }, secret)).status];
      expect([scope, ...statuses]).toEqual([scope, reads, writes]);
    }
    const elsewhere = await token(["read", "write"], [other.id]);
    expect((await call(path, { token: elsewhere })).status).toBe(404);
    expect((await call(path.replace(shop.id, other.id), { token: elsewhere })).status).toBe(404);
    expect((await correct({ revision: 1, flows: [] }, elsewhere)).status).toBe(404);
    expect((await call(path, { token: shop.publicKey })).status).toBe(401);
    for (const missing of [path.replace("pr-412", "nope"), path.replace(issue, "nope")])
      expect((await call(missing)).status).toBe(404);
  });

  it("go away with the attempt and with the issue", async () => {
    const stored = () => (db.prepare("SELECT COUNT(*) n FROM issue_fix_reviews").get() as { n: number }).n;
    await correct({ revision: 0, flows });
    expect((await call(fixes(), { method: "DELETE" })).status).toBe(204);
    expect(stored()).toBe(0);
    await call(fixes(), { method: "PATCH", body: { pullRequestUrl: "https://example.invalid/pull/1" } });
    await correct({ revision: 0, flows });
    db.prepare("DELETE FROM issues WHERE id = ?").run(issue);
    expect(stored()).toBe(0);
  });
});

it("follows what is erased, because nothing of a verdict is stored", async () => {
  expect((await ios()).withFix).toMatchObject({ people: 200, days: 2000 });
  const erased = await call(`/api/apps/${shop.id}/users/u7`, { method: "DELETE", body: { confirm: "u7" } });
  expect(erased.status).toBe(204);
  expect((await ios()).withFix).toMatchObject({ people: 199, days: 1990 });
  expect(now).toBeGreaterThan(0);
  use({ ctx: OLD, from: 1, to: 1, people: 1 });
});

it("adds its table to a database of an earlier version without touching the rest", async () => {
  const path = `${await tempDir("reviews")}/pulso.db`;
  const old = openDb(path);
  old.exec(`DROP TABLE issue_fix_reviews;
    INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_a', 'x', 1);
    INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen) VALUES ('i', 'a', 'f', 'T', 'm', 1, 1);
    INSERT INTO issue_fixes (app_id, issue_id, id, revision, facts, created_at, updated_at) VALUES ('a', 'i', 'x', 1, '{}', 1, 1)`);
  const before = old.prepare("SELECT * FROM issue_fixes").all();
  old.close();
  for (let i = 0; i < 2; i++) {
    const upgraded = openDb(path);
    expect(upgraded.prepare("SELECT * FROM issue_fixes").all()).toEqual(before);
    expect(upgraded.prepare("SELECT COUNT(*) n FROM issue_fix_reviews").get()).toEqual({ n: i });
    if (i === 0) upgraded.exec("INSERT INTO issue_fix_reviews VALUES ('i', 'x', 1, '[]', '[]', 1)");
    upgraded.close();
  }
});
