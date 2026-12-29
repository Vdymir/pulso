// Stores the spans that backends send, in the thread that writes the telemetry (telemetry-work.ts), and says what came and what
// did not. Reading them is in backend-trace-report.ts.
import type { BackendCredentials, Sender } from "./backend-credentials.ts";
import { add, type Came, type Counts, createIntake, createStorage, merge, sourceOf } from "./backend-intake.ts";
import type { BackendConfig, BackendLimits } from "./backend-limits.ts";
import { cleanSpan, type Field, fieldsFor, weightOf } from "./backend-span-fields.ts";
import { BACKEND_LIMITS as LIMITS, type BackendTelemetry, type Rejection } from "./backend-trace-schemas.ts";
import { type DB, tx } from "./db.ts";
import { OTLP_LIMITS, type Span, type TraceRequest } from "./otlp-traces.ts";
import { DAY } from "./util.ts";

/** Spans in one transaction. The server answers others between two of them. */
const CHUNK = 100;
const SWEEP_CHUNK = 1_000;
/** What a span takes with its indexes, besides its texts. Measured: see docs/backend-traces.md. */
const SPAN_BYTES = 140;
export const spanBytes = (attributes: string | null, version: string | null) =>
  SPAN_BYTES + (attributes?.length ?? 0) + (version?.length ?? 0);
const OTHER_OPERATIONS = "(other operations)";
const [SERVER, CONSUMER] = [2, 5];

export type Stored = Came<Rejection>;

/** `db` is the file of the telemetry. The credentials are read from the main database before each part is stored. */
export const createSpanStore = (
  db: DB,
  { config, credentials, now }: { config: BackendConfig; credentials: BackendCredentials; now: () => number },
) => {
  const storageOf = createStorage(db, {
    table: "backend_sources",
    credentials,
    signal: "traces",
    maxBytes: config.megabytes * 1_000_000,
  });
  const q = {
    source: db.prepare("SELECT id FROM backend_sources WHERE app_id = ? AND environment = ? AND service = ?"),
    sources: db.prepare("SELECT COUNT(*) n FROM backend_sources WHERE app_id = ?"),
    addSource: db.prepare(
      "INSERT INTO backend_sources (app_id, environment, service, first_seen, last_seen) VALUES (?, ?, ?, ?4, ?4) RETURNING id",
    ),
    grow: db.prepare(
      "UPDATE backend_sources SET spans = spans + ?, bytes = bytes + ?, last_seen = MAX(last_seen, ?) WHERE id = ?",
    ),
    operation: db.prepare(
      `UPDATE backend_operations SET last_seen = MAX(last_seen, ?) WHERE source_id = ? AND kind = ? AND name = ? RETURNING id`,
    ),
    operations: db.prepare("SELECT COUNT(*) n FROM backend_operations WHERE source_id = ?"),
    addOperation: db.prepare(
      "INSERT INTO backend_operations (last_seen, source_id, kind, name) VALUES (?, ?, ?, ?) RETURNING id",
    ),
    span: db.prepare(
      `INSERT INTO backend_spans (source_id, operation_id, trace_id, span_id, parent_id, start_us, duration_us, error, entry,
         weight, version, attributes, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    ),
  };

  // ───────── Storing ─────────

  /**
   * Stores a request that was read, and pauses often. `hidden` are the extra names that the app chose to redact. Answers null
   * when the credential was revoked meanwhile.
   */
  const store = function* (sender: Sender, request: TraceRequest, hidden: readonly string[]): Generator<void, Stored | null> {
    const at = now();
    const [oldest, newest] = [(at - config.days * DAY) * 1_000, (at + LIMITS.aheadMs) * 1_000];
    const full = storageOf(sender.app_id).state === "full";
    const fields: readonly Field[] = fieldsFor(hidden);
    const rejected: Counts<Rejection> = {};
    add(rejected, "too_many_spans", request.omitted);

    const sources = new Map<string, number | null>();
    const operations = new Map<string, number>();
    const known = new Map<number, number>();
    const sourceId = (service: string) => {
      const before = sources.get(service);
      if (before !== undefined) return before;
      const row = (q.source.get(sender.app_id, sender.environment, service) ??
        ((q.sources.get(sender.app_id) as { n: number }).n < LIMITS.sourcesPerApp
          ? q.addSource.get(sender.app_id, sender.environment, service, at)
          : undefined)) as { id: number } | undefined;
      sources.set(service, row?.id ?? null);
      return row?.id ?? null;
    };
    const operationId = (source: number, kind: number, name: string): number => {
      const key = `${source}:${kind}:${name}`;
      const before = operations.get(key);
      if (before !== undefined) return before;
      let id = (q.operation.get(at, source, kind, name) as { id: number } | undefined)?.id;
      if (id === undefined) {
        const count = known.get(source) ?? (q.operations.get(source) as { n: number }).n;
        known.set(source, count);
        if (count >= LIMITS.operationsPerSource && name !== OTHER_OPERATIONS) id = operationId(source, kind, OTHER_OPERATIONS);
        else {
          id = (q.addOperation.get(at, source, kind, name) as { id: number }).id;
          known.set(source, count + 1);
        }
      }
      operations.set(key, id);
      return id;
    };
    const insert = (source: number, version: string | null, span: Span) => {
      const { name, attributes } = cleanSpan(span, fields);
      const entry = span.parentId === null || span.remoteParent || span.kind === SERVER || span.kind === CONSUMER;
      const { changes } = q.span.run(
        source,
        operationId(source, span.kind, name),
        span.traceId,
        span.spanId,
        span.parentId,
        span.startUs,
        span.durationUs,
        span.error ? 1 : 0,
        entry ? 1 : 0,
        weightOf(span.traceState, span.traceId),
        version,
        attributes,
        at,
      );
      return Number(changes) > 0 ? spanBytes(attributes, version) : 0;
    };

    let [accepted, repeated] = [0, 0];
    /** Null when the credential is gone. */
    const storeChunk = (group: { service: string; version: string | null }, spans: readonly Span[]) =>
      tx(db, () => {
        if (!credentials.allows(sender, "traces")) return false;
        const source = sourceId(group.service);
        if (source === null) {
          add(rejected, "too_many_services", spans.length);
          return true;
        }
        let [added, bytes] = [0, 0];
        for (const span of spans) {
          const size = insert(source, group.version, span);
          if (size > 0) added++;
          bytes += size;
        }
        accepted += spans.length;
        repeated += spans.length - added;
        q.grow.run(added, bytes, at, source);
        return true;
      });

    for (const group of request.groups) {
      merge(rejected, group.invalid);
      const source = sourceOf(sender, group.resource);
      const inTime = group.spans.filter((span) => {
        const reason = span.startUs < oldest ? "too_old" : span.startUs > newest ? "in_future" : null;
        if (typeof source !== "string" && reason) add(rejected, reason);
        return reason === null;
      });
      if (typeof source === "string") add(rejected, source, group.spans.length);
      else if (full) add(rejected, "storage_full", inTime.length);
      else
        for (let from = 0; from < inTime.length; from += CHUNK) {
          if (!storeChunk(source, inTime.slice(from, from + CHUNK))) return null;
          yield;
        }
    }
    return { accepted, repeated, rejected };
  };

  /** Deletes what is older than the server keeps, a little at a time. */
  const sweep = function* (): Generator<void, number> {
    const cutoff = now() - config.days * DAY;
    let total = 0;
    for (;;) {
      const deleted = tx(db, () => {
        const rows = db
          .prepare(
            `DELETE FROM backend_spans WHERE received_at < ? AND id IN (SELECT id FROM backend_spans ORDER BY id LIMIT ${SWEEP_CHUNK})
             RETURNING source_id, COALESCE(length(attributes), 0) + COALESCE(length(version), 0) size`,
          )
          .all(cutoff) as { source_id: number; size: number }[];
        const bySource = new Map<number, { spans: number; bytes: number }>();
        for (const { source_id, size } of rows) {
          const s = bySource.get(source_id) ?? { spans: 0, bytes: 0 };
          bySource.set(source_id, { spans: s.spans + 1, bytes: s.bytes + size + SPAN_BYTES });
        }
        for (const [id, s] of bySource) q.grow.run(-s.spans, -s.bytes, 0, id);
        return rows.length;
      });
      total += deleted;
      if (deleted < SWEEP_CHUNK) break;
      yield;
    }
    tx(db, () => {
      db.prepare("DELETE FROM backend_operations WHERE last_seen < ?").run(cutoff);
      db.prepare("DELETE FROM backend_sources WHERE last_seen < ? AND spans <= 0").run(cutoff);
    });
    return total;
  };

  return { store, sweep };
};
export type SpanStore = ReturnType<typeof createSpanStore>;

type SourceRow = {
  environment: string;
  service: string;
  spans: number;
  operations: number;
  first_seen: number;
  last_seen: number;
};
/** What the file of the telemetry says of the spans of an app. */
export const createSpanSources = (db: DB, options: Omit<Parameters<typeof createStorage>[1], "table" | "signal">) => {
  const all = db.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM backend_operations o WHERE o.source_id = s.id) operations
     FROM backend_sources s WHERE s.app_id = ? ORDER BY s.environment, s.service`,
  );
  return {
    storageOf: createStorage(db, { ...options, table: "backend_sources", signal: "traces" }),
    sources: (appId: string) => all.all(appId) as SourceRow[],
  };
};
export type SpanSources = ReturnType<typeof createSpanSources>;

/** What the main database knows of the reception: `db` has the credentials, and the counts of what came. */
export const createBackendTraces = (
  db: DB,
  {
    config,
    credentials,
    limits,
    stored,
    now,
  }: {
    config: BackendConfig;
    credentials: BackendCredentials;
    limits: BackendLimits;
    stored: SpanSources;
    now: () => number;
  },
) => {
  const intake = createIntake<Rejection>(db, { table: "backend_intake", now });
  const services = db.prepare("SELECT id, environment, name FROM services WHERE app_id = ?");

  const status = (appId: string): BackendTelemetry => {
    const { week, lastAcceptedAt, lastProblemAt } = intake.read(appId);
    const { requests, accepted, repeated, rejected, refused } = week;
    const { state, bytes, serverBytes, maxBytes } = stored.storageOf(appId);
    const serviceIds = new Map(
      (services.all(appId) as { id: string; environment: string; name: string }[]).map((s) => [
        `${s.environment}\n${s.name}`,
        s.id,
      ]),
    );
    return {
      enabled: config.enabled,
      credentials: credentials.list(appId).filter((c) => c.signals.includes("traces")).length,
      retentionDays: config.days,
      limits: {
        spansPerMinute: limits.rates,
        spansPerRequest: OTLP_LIMITS.spans,
        bodyBytes: LIMITS.bodyBytes,
        decompressedBytes: LIMITS.decompressedBytes,
        services: LIMITS.sourcesPerApp,
        operationsPerService: LIMITS.operationsPerSource,
      },
      storage: { state, bytes, serverBytes, maxBytes },
      lastAcceptedAt,
      lastProblemAt,
      week: { requests, accepted, repeated, rejected, refused },
      sources: stored.sources(appId).map((s) => ({
        environment: s.environment,
        service: s.service,
        serviceId: serviceIds.get(`${s.environment}\n${s.service}`) ?? null,
        spans: s.spans,
        operations: s.operations,
        firstSeenAt: s.first_seen,
        lastSeenAt: s.last_seen,
      })),
    };
  };

  return { note: intake.note, refuse: intake.refuse, prune: intake.prune, status };
};
export type BackendTraces = ReturnType<typeof createBackendTraces>;

/** Deletes the spans of an app, a little at a time. Its credentials are already gone, so nothing more arrives. */
export const eraseBackendTraces = function* (db: DB, appId: string): Generator<void, void> {
  const sources = (db.prepare("SELECT id FROM backend_sources WHERE app_id = ?").all(appId) as { id: number }[]).map((s) => s.id);
  if (sources.length === 0) return;
  const { first, last } = db
    .prepare(
      "SELECT (SELECT COALESCE(MIN(id), 0) FROM backend_spans) first, (SELECT COALESCE(MAX(id), 0) FROM backend_spans) last",
    )
    .get() as { first: number; last: number };
  // No index has every span by its source, because only this would use it.
  const chunk = db.prepare(
    "DELETE FROM backend_spans WHERE id > ? AND id <= ? AND source_id IN (SELECT value FROM json_each(?))",
  );
  for (let from = first - 1; from < last; from += SWEEP_CHUNK) {
    chunk.run(from, from + SWEEP_CHUNK, JSON.stringify(sources));
    yield;
  }
  db.prepare("DELETE FROM backend_sources WHERE app_id = ?").run(appId);
};
