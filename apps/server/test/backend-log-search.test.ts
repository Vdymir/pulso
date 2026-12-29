// Looking for logs: filters, the text that somebody writes, pages while more come, and how much one answer reads.
import { describe, expect, it } from "bun:test";
import { LOG_LIMITS } from "../src/backend-log-levels.ts";
import { createBackendLogReport } from "../src/backend-log-report.ts";
import type { BackendLogList } from "../src/backend-log-schemas.ts";
import { openDb } from "../src/db.ts";
import { HOUR, SHOP, START, traceId } from "./helpers/otlp.ts";
import { logs, logWorlds } from "./helpers/otlp-logs.ts";

const ready = logWorlds();
const messages = ({ logs }: BackendLogList) => logs.map((l) => l.message);
const every = { minLevel: "trace", text: "message" };

describe("the search of logs", () => {
  it("filters by level, service, environment, trace, group and time", async () => {
    const w = await ready({}, { logs: every });
    const staging = await w.newCredential(w.id, { environment: "staging", signals: ["logs"] });
    await w.write([
      { body: "a", severity: 9 },
      { body: "b", severity: 13, at: 10 },
      { body: "c", severity: 17, at: 20, trace: traceId(7) },
    ]);
    await w.write([{ body: "d", at: 30, trace: traceId(7) }], { ...SHOP, "service.name": "stock" });
    await w.sendLogs(logs([{ body: "e", at: 40 }], { "service.name": "shop" }), {}, staging.secret);
    const find = async (filters: Record<string, string | number>) => messages(await w.search(filters)).join("");
    expect(await find({})).toBe("edcba");
    expect(await find({ level: "warn" })).toBe("edcb");
    expect(await find({ service: "shop" })).toBe("ecba");
    expect(await find({ service: "shop", environment: "production" })).toBe("cba");
    expect(await find({ environment: "staging" })).toBe("e");
    expect(await find({ trace: traceId(7) })).toBe("dc");
    expect(await find({ trace: traceId(7).toUpperCase(), service: "stock" })).toBe("d");
    expect(await find({ from: START + 10, to: START + 20 })).toBe("cb");
    expect(await find({ service: "missing" })).toBe("");
    const { group } = (await w.search({ text: "c" })).logs[0]!;
    expect(await find({ group })).toBe("c");
    // The last day, unless somebody says when. A trace is looked for in all that is kept.
    w.now += 26 * HOUR;
    expect(await find({})).toBe("");
    expect(await find({ trace: traceId(7) })).toBe("dc");
    expect(await find({ from: START })).toBe("edcba");
  });

  it("takes each word as it is, in any order and in any part of a log", async () => {
    const w = await ready({}, { logs: every });
    await w.write([
      { body: "Payment failed at 100% of quota", at: 1 },
      { body: "file a_b is missing", at: 2, attributes: { "exception.type": "NotFoundError" } },
      { body: "file axb is missing", at: 3 },
      { body: "path C:\\temp is full", at: 4 },
      { body: "it's OR 1=1 --", at: 5 },
    ]);
    const find = async (text: string) => (await w.search({ text })).logs.map((l) => l.at - START);
    expect(await find("FAILED payment")).toEqual([1]);
    expect(await find("%")).toEqual([1]);
    expect(await find("a_b")).toEqual([2]);
    expect(await find("_")).toEqual([2]);
    expect(await find("\\")).toEqual([4]);
    expect(await find("notfound file")).toEqual([2]);
    expect(await find("payments missing")).toEqual([3, 2]);
    expect(await find("' OR 1=1")).toEqual([5]);
    for (const nothing of ['"', "*", "NEAR(a b)", "^payment", "a%b", "x' UNION SELECT 1 --"])
      expect(await find(nothing)).toEqual([]);
  });

  it("refuses what it cannot look for", async () => {
    const w = await ready();
    for (const query of [
      "text=",
      `text=${"x".repeat(LOG_LIMITS.searchChars + 1)}`,
      `text=${Array.from({ length: LOG_LIMITS.searchWords + 1 }, () => "x").join("+")}`,
      "level=loud",
      "trace=abc",
      "cursor=1",
      "cursor=1.2.3",
      "limit=0",
      "limit=101",
      "group=x",
      "from=x",
      "txet=typo",
    ])
      expect((await w.api(`${w.base}/backend-logs?${query}`)).status).toBe(400);
    expect((await w.api("/api/apps/missing/backend-logs")).status).toBe(404);
  });

  it("gives each log once, also those of the same moment and while more come", async () => {
    const w = await ready();
    const burst = (at: number) => w.write(Array.from({ length: 7 }, () => ({ at })));
    await burst(0);
    await burst(5);
    await w.write([{ at: 5 }], { ...SHOP, "service.name": "stock" });
    const before = w.stored().map((l) => String(l.id));
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const found: BackendLogList = await w.search({ limit: 4, to: START + 60_000, ...(cursor === null ? {} : { cursor }) });
      seen.push(...found.logs.map((l) => l.id));
      cursor = found.next;
      if (cursor === null) break;
      // Newer ones, which are not in the pages that are left.
      await w.write([{ at: 1_000 + page }]);
    }
    expect(cursor).toBeNull();
    expect(seen.toSorted()).toEqual(before.toSorted());
  });

  it("counts similar logs together", async () => {
    const w = await ready({}, { logs: { text: "message" } });
    await w.write([
      ...Array.from({ length: 5 }, (_, i) => ({ body: `order ${i} failed`, at: i })),
      { body: "disk is full", severity: 21 },
      { body: "slow answer", severity: 13 },
    ]);
    const found = await w.groups();
    expect(found).toMatchObject({ onlyFrom: null, omittedGroups: 0 });
    expect(found.groups.map((g) => [g.message, g.logs, g.level])).toEqual([
      ["order [n] failed", 5, "error"],
      ["disk is full", 1, "fatal"],
      ["slow answer", 1, "warn"],
    ]);
    expect(found.groups[0]).toMatchObject({ firstAt: START, lastAt: START + 4 });
    expect(messages(await w.search({ group: found.groups[0]!.group, limit: 1 }))).toEqual(["order 4 failed"]);
    expect((await w.groups({ level: "fatal" })).groups).toHaveLength(1);
    expect((await w.groups({ text: "order" })).groups).toHaveLength(1);
    expect((await w.groups({ service: "other" })).groups).toEqual([]);
  });
});

describe("how much a search reads", () => {
  /** A loud service with a log each millisecond, and a quiet one with one each second. */
  const filled = (loud: number, quiet: number) => {
    const db = openDb(":memory:");
    db.exec(`INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES ('a', 'A', 'pk_a', 'rc', 0);
      INSERT INTO backend_log_sources (id, app_id, environment, service, first_seen, last_seen)
        VALUES (1, 'a', 'production', 'loud', 0, 0), (2, 'a', 'production', 'quiet', 0, 0);
      INSERT INTO backend_log_groups (id, source_id, text, logger, event, error_type, last_seen)
        VALUES (1, 1, 'loud text', '', '', '', 0), (2, 2, 'quiet text', '', '', '', 0), (3, 1, 'needle', '', '', '', 0);`);
    const insert = (source: number, count: number, everyUs: number) =>
      db.exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})
        INSERT INTO backend_logs (source_id, group_id, time_us, time_from, severity, received_at)
        SELECT ${source}, IIF(${source} = 1 AND i = 0, 3, ${source}), ${START * 1_000} + i * ${everyUs}, 0, 17, 0 FROM n`);
    insert(1, loud, 1_000);
    insert(2, quiet, 1_000_000);
    return db;
  };
  const query = { limit: 50, from: START - HOUR, to: START + HOUR };

  it("says how far it got when its time ends, and goes on from there until the end", () => {
    const db = filled(20_000, 20);
    // The clock of the search moves by its limit each time that it looks at it.
    let clock = 0;
    const slow = createBackendLogReport(db, { days: 3, now: () => START + HOUR, elapsed: () => (clock += LOG_LIMITS.scanMs) });
    let found = slow.search("a", { ...query, text: "needle" });
    expect(found.logs).toEqual([]);
    expect(found.searchedFrom).toBeGreaterThan(START);
    let pages = 1;
    for (let last = found.searchedFrom!; found.next !== null; pages++) {
      found = slow.search("a", { ...query, text: "needle", cursor: found.next });
      expect(found.searchedFrom ?? 0).toBeLessThan(last);
      last = found.searchedFrom ?? 0;
      if (found.logs.length > 0) break;
    }
    expect(messages(found)).toEqual(["needle"]);
    expect(pages).toBeGreaterThan(5);
    // With time enough, one answer does it.
    const report = createBackendLogReport(db, { days: 3, now: () => START + HOUR });
    expect(report.search("a", { ...query, text: "needle" })).toMatchObject({
      searchedFrom: null,
      next: null,
      logs: [{ at: START }],
    });
    db.close();
  });

  it("looks at the same time of every service, and gives a quiet one its part", () => {
    const db = filled(20_000, 20);
    const report = createBackendLogReport(db, { days: 3, now: () => START + HOUR });
    const { logs } = report.search("a", { ...query, limit: 100 });
    // The newest of all, whatever service it is from: the quiet one ends a second before the loud one.
    expect(logs.map((l) => l.at)).toEqual(logs.map((l) => l.at).toSorted((a, b) => b - a));
    expect(logs[0]).toMatchObject({ service: "loud", at: START + 19_999 });
    const { groups } = report.groups("a", {});
    expect(groups.map((g) => [g.service, g.logs])).toEqual([
      ["loud", 19_999],
      ["quiet", 20],
      ["loud", 1],
    ]);
    db.close();
  });
});
