import { type DB, parse, snapshot } from "./db.ts";
import { fillDays, ratio, reader, type Range } from "./metrics-base.ts";
import { DAY, percentile } from "./util.ts";

/** Measurements read back in time to find the latest traces before grouping the whole period instead. */
const WALK_ROWS = 5_000;

export const createPerformanceMetrics = (db: DB) => {
  const { all } = reader(db);
  const performance = (appId: string, r: Range) => {
    const names = all(
      `SELECT name, unit, COUNT(*) count FROM perf WHERE app_id = ? AND ts BETWEEN ? AND ? GROUP BY name, unit ORDER BY count DESC LIMIT 50`,
      appId,
      r.from,
      r.to,
    );
    const metrics = names.map((m) => {
      const values = all(
        "SELECT value FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 20000",
        appId,
        m.name,
        r.from,
        r.to,
      )
        .map((x) => Number(x.value))
        .sort((a, b) => a - b);
      return {
        name: m.name,
        unit: m.unit,
        count: m.count,
        p50: percentile(values, 0.5),
        p75: percentile(values, 0.75),
        p95: percentile(values, 0.95),
      };
    });
    const dailyP75 = (name: string) => {
      const rows = all(
        `SELECT ts / ${DAY} day, value FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY day, value`,
        appId,
        name,
        r.from,
        r.to,
      );
      const byDay = new Map<number, number[]>();
      for (const row of rows) {
        const values = byDay.get(Number(row.day));
        if (values) values.push(Number(row.value));
        else byDay.set(Number(row.day), [Number(row.value)]);
      }
      return fillDays(
        r,
        [...byDay.entries()].map(([day, v]) => ({ day, p75: percentile(v, 0.75) })),
        () => ({ p75: null as number | null }),
      );
    };
    const httpRows = all(
      `SELECT json_extract(attrs, '$.method') method, json_extract(attrs, '$.host') host, json_extract(attrs, '$.path') path,
              json_extract(attrs, '$.status') status, value
       FROM perf WHERE app_id = ? AND name = 'http.request' AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 50000`,
      appId,
      r.from,
      r.to,
    );
    const routes = new Map<string, { method: string; host: string; path: string; values: number[]; failures: number }>();
    for (const row of httpRows) {
      const key = `${row.method} ${row.host}${row.path}`;
      const route = routes.get(key) ?? {
        method: String(row.method),
        host: String(row.host ?? ""),
        path: String(row.path),
        values: [] as number[],
        failures: 0,
      };
      route.values.push(Number(row.value));
      if (Number(row.status) === 0 || Number(row.status) >= 500) route.failures++;
      routes.set(key, route);
    }
    const http = [...routes.values()]
      .map((x) => {
        const v = x.values.sort((a, b) => a - b);
        return {
          method: x.method,
          host: x.host,
          path: x.path,
          count: v.length,
          p50: percentile(v, 0.5),
          p95: percentile(v, 0.95),
          errorRate: ratio(x.failures, v.length),
        };
      })
      .sort((a, b) => (b.p95 ?? 0) * b.count - (a.p95 ?? 0) * a.count)
      .slice(0, 25);
    const trends = Object.fromEntries(
      ["app.start", "web.lcp", "web.inp"].filter((n) => metrics.some((m) => m.name === n)).map((n) => [n, dailyP75(n)]),
    );
    /** Percentiles of one metric grouped by one attribute, for per-screen and per-startup-type tables. */
    const groupedBy = (name: string, attr: string, limit: number) => {
      const rows = all(
        `SELECT json_extract(attrs, '$.${attr}') label, value FROM perf
         WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 50000`,
        appId,
        name,
        r.from,
        r.to,
      );
      const groups = new Map<string, number[]>();
      for (const row of rows) {
        const label = row.label === null || row.label === undefined ? "" : String(row.label);
        const values = groups.get(label);
        if (values) values.push(Number(row.value));
        else groups.set(label, [Number(row.value)]);
      }
      return [...groups.entries()]
        .map(([label, values]) => {
          const v = values.sort((a, b) => a - b);
          return { label, count: v.length, p50: percentile(v, 0.5), p75: percentile(v, 0.75), p95: percentile(v, 0.95) };
        })
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, limit);
    };
    const screens = groupedBy("screen.load", "screen", 25).map(({ label, ...rest }) => ({ screen: label, ...rest }));
    const startup = groupedBy("app.start", "type", 5).map(({ label, ...rest }) => ({ type: label || "unknown", ...rest }));
    return { metrics, http, trends, screens, startup };
  };

  // ───────── Traces ─────────

  /**
   * The traces that can be among the 50 latest: reading measurements from the newest, the first of each trace is its
   * end. Null when the walk is too long, as in an app whose measurements rarely belong to a trace.
   */
  const recentTraces = (appId: string, r: Range) => {
    const rows = db
      .prepare(`SELECT trace_id, ts FROM perf WHERE app_id = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT ${WALK_ROWS + 1}`)
      .iterate(appId, r.from, r.to) as Iterable<{ trace_id: string | null; ts: number }>;
    const found = new Set<string>();
    let read = 0;
    let last = 0;
    for (const row of rows) {
      // Traces that end at the same moment as the 50th compete with it.
      if (found.size >= 50 && row.ts !== last) return [...found];
      if (++read > WALK_ROWS) return null;
      if (row.trace_id === null || found.has(row.trace_id)) continue;
      found.add(row.trace_id);
      last = row.ts;
    }
    return [...found];
  };

  /** Most recent traces in the range, slowest first when `slow` is set. Spans start at `ts - value`. */
  const traces = (appId: string, r: Range, opts: { name?: string | undefined; slow?: boolean } = {}) => {
    // Keep selection and aggregation on the same snapshot while ingestion continues.
    return snapshot(db, () => {
      const recent = opts.slow || opts.name ? null : recentTraces(appId, r);
      // Unary + keeps SQLite on the trace index instead of scanning the full time range.
      const rows = all(
        `SELECT trace_id, MIN(ts - value) start, MAX(ts) end, COUNT(*) spans,
              SUM(CASE WHEN status = 'error' OR (name = 'http.request' AND (json_extract(attrs, '$.status') = 0
                OR json_extract(attrs, '$.status') >= 500)) THEN 1 ELSE 0 END) errors,
              MAX(platform) platform, MAX(app_version) app_version,
              (SELECT p.name FROM perf p WHERE p.app_id = perf.app_id AND p.trace_id = perf.trace_id
                ORDER BY p.parent_span_id IS NOT NULL, p.ts - p.value LIMIT 1) root
       FROM perf WHERE app_id = ? AND trace_id ${recent ? "IN (SELECT value FROM json_each(?))" : "IS NOT NULL"} AND ${recent ? "+ts" : "ts"} BETWEEN ? AND ?
       GROUP BY ${recent ? "+" : ""}trace_id ${opts.name ? "HAVING root = ?" : ""}
       ORDER BY ${opts.slow ? "end - start DESC" : "end DESC"} LIMIT 50`,
        appId,
        ...(recent ? [JSON.stringify(recent)] : []),
        r.from,
        r.to,
        ...(opts.name ? [opts.name] : []),
      );
      return {
        traces: rows.map((t) => ({
          traceId: String(t.trace_id),
          name: String(t.root),
          startedAt: Math.round(Number(t.start)),
          durationMs: Math.round((Number(t.end) - Number(t.start)) * 1000) / 1000,
          spans: Number(t.spans),
          errors: Number(t.errors ?? 0),
          platform: t.platform ?? null,
          appVersion: t.app_version ?? null,
        })),
      };
    });
  };

  /** Every span of one trace with its offset from the trace start, or null when the trace is unknown. */
  const trace = (appId: string, traceId: string) => {
    const rows = all(
      `SELECT span_id, parent_span_id, name, ts, value, status, attrs, platform, app_version, session_id, propagated
       FROM perf WHERE app_id = ? AND trace_id = ? ORDER BY ts - value, ts LIMIT 1000`,
      appId,
      traceId,
    );
    if (rows.length === 0) return null;
    const start = Math.min(...rows.map((s) => Number(s.ts) - Number(s.value)));
    const end = Math.max(...rows.map((s) => Number(s.ts)));
    return {
      traceId,
      startedAt: Math.round(start),
      durationMs: Math.round((end - start) * 1000) / 1000,
      spans: rows.map((s) => ({
        spanId: String(s.span_id),
        parentSpanId: s.parent_span_id ?? null,
        name: String(s.name),
        offsetMs: Math.round((Number(s.ts) - Number(s.value) - start) * 1000) / 1000,
        durationMs: Number(s.value),
        status: s.status ?? null,
        attrs: parse<Record<string, string | number | boolean>>(s.attrs) ?? {},
        platform: s.platform ?? null,
        appVersion: s.app_version ?? null,
        sessionId: s.session_id ?? null,
        ...(s.propagated === null ? {} : { propagated: s.propagated === 1 }),
      })),
    };
  };

  return { performance, traces, trace };
};
