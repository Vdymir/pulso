import { expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import { createPerformanceMetrics } from "../src/performance-metrics.ts";

it("keeps ties at the cutoff and falls back for sparse, filtered and slow traces", () => {
  const db = openDb(":memory:");
  db.exec("INSERT INTO apps(id,name,public_key,rc_webhook_auth,created_at) VALUES('a','A','pk_demo','demo',1)");
  const add = db.prepare("INSERT INTO perf(id,app_id,ts,name,value,unit,trace_id) VALUES(?,'a',?,?,?,'ms',?)");
  for (let i = 0; i < 55; i++) add.run(String(i), 100, i === 0 ? "rare" : "common", i + 1, String(i));
  const { traces } = createPerformanceMetrics(db);
  const range = { from: 0, to: 200, days: 1 };
  const recent = traces("a", range);
  expect(recent.traces).toHaveLength(50);
  expect(traces("a", range, { name: "rare" }).traces.map((t) => t.traceId)).toEqual(["0"]);
  expect(traces("a", range, { slow: true }).traces[0]?.traceId).toBe("54");
  db.exec(
    "WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<5001) INSERT INTO perf(id,app_id,ts,name,value,unit) SELECT 'm'||i,'a',150,'metric',1,'ms' FROM t",
  );
  expect(traces("a", range)).toEqual(recent);
  db.close();
});
