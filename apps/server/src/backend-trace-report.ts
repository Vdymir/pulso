// Reads the spans of the backends: lists, one trace and how long each operation takes. It runs in the query workers.
import {
  BACKEND_LIMITS as LIMITS,
  type BackendOperations,
  type BackendQuery,
  type BackendTrace,
  type BackendTraces,
  KINDS,
} from "./backend-trace-schemas.ts";
import { readAttributes } from "./backend-span-fields.ts";
import { type DB, parse, snapshot } from "./db.ts";
import { DAY, percentile } from "./util.ts";

type Source = { id: number; environment: string; service: string };
type EntryRow = { id: number; start_us: number; duration_us: number };
type SpanRow = {
  source_id: number;
  trace_id: Uint8Array;
  span_id: Uint8Array;
  parent_id: Uint8Array | null;
  name: string;
  kind: number;
  start_us: number;
  duration_us: number;
  error: number;
  version: string | null;
  attributes: string | null;
};
const hex = (id: Uint8Array) => Buffer.from(id).toString("hex");
const ms = (us: number) => Math.round(us) / 1_000;
const kindOf = (kind: number) => KINDS[kind] ?? "internal";
const SPAN = `SELECT s.source_id, s.trace_id, s.span_id, s.parent_id, o.name, o.kind, s.start_us, s.duration_us, s.error, s.version,
  s.attributes FROM backend_spans s JOIN backend_operations o ON o.id = s.operation_id`;
/** Matching spans of a source that are looked at to find as many different traces as a list shows. */
const LOOKED = 2_000;

/** The value under which a share of the total weight falls, of values in ascending order. */
const weightedPercentile = (sorted: readonly { value: number; weight: number }[], total: number, share: number) => {
  let sum = 0;
  for (const { value, weight } of sorted) {
    sum += weight;
    if (sum >= total * share) return value;
  }
  return sorted.at(-1)?.value ?? 0;
};

export const createBackendTraceReport = (db: DB, { days, now }: { days: number; now: () => number }) => {
  const sourcesOf = (appId: string, { environment, service }: Partial<BackendQuery> = {}) =>
    (
      db.prepare("SELECT id, environment, service FROM backend_sources WHERE app_id = ? ORDER BY id").all(appId) as Source[]
    ).filter((s) => (environment ?? s.environment) === s.environment && (service ?? s.service) === s.service);

  /** The last day by default. Clocks may be ahead, so without an end there is none. */
  const periodOf = ({ from, to }: BackendQuery) => {
    const end = to ?? now() + LIMITS.aheadMs;
    const oldest = now() - days * DAY;
    return { from: Math.max(from ?? Math.min(end, now()) - DAY, oldest), to: end };
  };

  /** Where to stop reading a source: from the start of the period, or later when it has more spans than its part. */
  const scan = (sources: readonly Source[], period: { from: number; to: number }) => {
    const part = Math.floor(LIMITS.scanned / Math.max(sources.length, 1));
    const past = db.prepare(
      `SELECT start_us FROM backend_spans WHERE entry = 1 AND source_id = ? AND start_us BETWEEN ? AND ?
       ORDER BY start_us DESC LIMIT 1 OFFSET ${part}`,
    );
    let onlyFrom: number | null = null;
    for (const s of sources) {
      const row = past.get(s.id, period.from * 1_000, period.to * 1_000) as { start_us: number } | undefined;
      if (row) onlyFrom = Math.max(onlyFrom ?? 0, Math.floor(row.start_us / 1_000) + 1);
    }
    // The same moment for all of them, so that their numbers can be compared.
    return { ...period, onlyFrom, startUs: (onlyFrom ?? period.from) * 1_000, endUs: period.to * 1_000 };
  };

  const traces = (appId: string, query: BackendQuery): BackendTraces =>
    snapshot(db, () => {
      const all = sourcesOf(appId);
      const sources = sourcesOf(appId, query);
      const { startUs, endUs, ...period } = scan(sources, periodOf(query));
      const filters = [
        ...(query.minMs === undefined ? [] : [`duration_us >= ${Math.round(query.minMs * 1_000)}`]),
        ...(query.errors ? ["error = 1"] : []),
        ...(query.operation === undefined
          ? []
          : ["operation_id IN (SELECT id FROM backend_operations WHERE source_id = ?1 AND name = ?4)"]),
      ];
      const slow = query.sort === "slow";
      const matching = db.prepare(
        `SELECT id, start_us, duration_us FROM backend_spans WHERE entry = 1 AND source_id = ?1 AND start_us BETWEEN ?2 AND ?3
         ${filters.map((f) => `AND ${f}`).join(" ")} ORDER BY ${slow ? "duration_us" : "start_us"} DESC LIMIT ${LOOKED}`,
      );
      const traceOf = db.prepare("SELECT trace_id FROM backend_spans WHERE id = ?");
      /** The first span of each of the first traces of a source. */
      const firstOf = (s: Source) => {
        const first = new Map<string, EntryRow>();
        for (const row of matching.iterate(s.id, startUs, endUs, ...values) as Iterable<EntryRow>) {
          const traceId = hex((traceOf.get(row.id) as { trace_id: Uint8Array }).trace_id);
          if (!first.has(traceId)) first.set(traceId, row);
          if (first.size >= LIMITS.listed) break;
        }
        return [...first.values()];
      };
      const values = query.operation === undefined ? [] : [query.operation];
      const found = sources
        .flatMap(firstOf)
        .sort((a, b) => (slow ? b.duration_us - a.duration_us : b.start_us - a.start_us) || a.id - b.id);

      const one = db.prepare(`${SPAN} WHERE s.id = ?`);
      const whole = db.prepare(
        `SELECT source_id, error FROM backend_spans WHERE trace_id = ? AND source_id IN (SELECT value FROM json_each(?))
         LIMIT ${LIMITS.shownSpans}`,
      );
      const byId = new Map(all.map((s) => [s.id, s]));
      const ids = JSON.stringify([...byId.keys()]);
      const listed = new Map<string, BackendTraces["traces"][number]>();
      for (const { id } of found) {
        if (listed.size >= LIMITS.listed) break;
        const span = one.get(id) as SpanRow;
        const traceId = hex(span.trace_id);
        if (listed.has(traceId)) continue;
        const spans = whole.all(span.trace_id, ids) as { source_id: number; error: number }[];
        const { service, environment } = byId.get(span.source_id)!;
        listed.set(traceId, {
          traceId,
          spanId: hex(span.span_id),
          service,
          environment,
          operation: span.name,
          kind: kindOf(span.kind),
          startedAt: Math.floor(span.start_us / 1_000),
          durationMs: ms(span.duration_us),
          error: span.error === 1,
          spans: spans.length,
          errors: spans.filter((s) => s.error === 1).length,
          services: [...new Set(spans.map((s) => byId.get(s.source_id)!.service))].sort(),
        });
      }
      return { ...period, traces: [...listed.values()] };
    });

  /** Null when nothing of it is stored in this app. */
  const trace = (appId: string, traceId: string): BackendTrace | null =>
    snapshot(db, () => {
      const byId = new Map(sourcesOf(appId).map((s) => [s.id, s]));
      const where = "s.trace_id = ? AND s.source_id IN (SELECT value FROM json_each(?))";
      const args = [Buffer.from(traceId, "hex"), JSON.stringify([...byId.keys()])] as const;
      const rows = db
        .prepare(`${SPAN} WHERE ${where} ORDER BY s.start_us, s.duration_us DESC, s.span_id LIMIT ${LIMITS.shownSpans}`)
        .all(...args) as SpanRow[];
      if (rows.length === 0) return null;
      const { n } = db.prepare(`SELECT COUNT(*) n FROM backend_spans s WHERE ${where}`).get(...args) as { n: number };
      const start = Math.min(...rows.map((s) => s.start_us));
      const present = new Set(rows.map((s) => hex(s.span_id)));
      return {
        traceId,
        startedAt: Math.floor(start / 1_000),
        durationMs: ms(Math.max(...rows.map((s) => s.start_us + s.duration_us)) - start),
        omittedSpans: n - rows.length,
        missingParents: rows.filter((s) => s.parent_id !== null && !present.has(hex(s.parent_id))).length,
        spans: rows.map((s) => {
          const { service, environment } = byId.get(s.source_id)!;
          return {
            spanId: hex(s.span_id),
            parentSpanId: s.parent_id && hex(s.parent_id),
            service,
            environment,
            version: s.version,
            name: s.name,
            kind: kindOf(s.kind),
            offsetMs: ms(s.start_us - start),
            durationMs: ms(s.duration_us),
            status: s.error === 1 ? "error" : null,
            attrs: readAttributes(parse(s.attributes)),
          };
        }),
      };
    });

  const operations = (appId: string, query: BackendQuery): BackendOperations =>
    snapshot(db, () => {
      const sources = sourcesOf(appId, query);
      const { startUs, endUs, ...period } = scan(sources, periodOf(query));
      const read = db.prepare(
        `SELECT operation_id id, duration_us value, error, weight FROM backend_spans
         WHERE entry = 1 AND source_id = ? AND start_us BETWEEN ? AND ?`,
      );
      const nameOf = db.prepare("SELECT name, kind FROM backend_operations WHERE id = ?");
      type Group = { source: Source; errors: number; unknown: number; spans: { value: number; weight: number }[] };
      const groups = new Map<number, Group>();
      for (const source of sources)
        for (const row of read.iterate(source.id, startUs, endUs) as Iterable<Record<string, number | null>>) {
          const id = row.id!;
          const group = groups.get(id) ?? { source, errors: 0, unknown: 0, spans: [] };
          if (group.spans.length === 0) groups.set(id, group);
          group.errors += row.error!;
          if (row.weight === null) group.unknown++;
          group.spans.push({ value: row.value!, weight: row.weight ?? 1 });
        }
      const biggest = [...groups].sort(([a, x], [b, y]) => y.spans.length - x.spans.length || a - b);
      return {
        ...period,
        omittedOperations: Math.max(0, groups.size - LIMITS.shownOperations),
        operations: biggest.slice(0, LIMITS.shownOperations).map(([id, { source, errors, unknown, spans }]) => {
          const { name, kind } = nameOf.get(id) as { name: string; kind: number };
          const sorted = spans.sort((a, b) => a.value - b.value);
          const total = spans.reduce((sum, s) => sum + s.weight, 0);
          const sampling = unknown > 0 ? "unknown" : spans.some((s) => s.weight > 1) ? "sampled" : "none";
          // Without every rate, each span that came counts once, and `sampling` says so.
          const values = sampling === "sampled" ? null : sorted.map((s) => s.value);
          const at = (share: number) => ms(values ? percentile(values, share)! : weightedPercentile(sorted, total, share));
          return {
            service: source.service,
            environment: source.environment,
            operation: name,
            kind: kindOf(kind),
            received: spans.length,
            errors,
            estimated: unknown > 0 ? null : Math.round(total),
            sampling,
            p50: at(0.5),
            p95: at(0.95),
            p99: at(0.99),
          };
        }),
      };
    });

  return { traces, trace, operations };
};
export type BackendTraceReport = ReturnType<typeof createBackendTraceReport>;
