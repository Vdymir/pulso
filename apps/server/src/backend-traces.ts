// Stores the spans that backends send, and says what came and what did not. Reading them is in backend-trace-report.ts. This
// file only needs its own tables, so that they can move to another database one day.
import { type CredentialRow, type BackendCredentials, type Sender } from "./backend-credentials.ts";
import { type BackendConfig, type BackendLimits } from "./backend-limits.ts";
import { cleanSpan, type Field, fieldsFor, readResource, weightOf } from "./backend-span-fields.ts";
import {
  BACKEND_LIMITS as LIMITS,
  type BackendTelemetry,
  type Intake,
  type Refusal,
  type Rejection,
} from "./backend-trace-schemas.ts";
import { type DB, parse, tx } from "./db.ts";
import { IDENTIFIER } from "./execution-context.ts";
import { OTLP_LIMITS, type Span, type SpanGroup, type TraceRequest } from "./otlp-traces.ts";
import { DAY } from "./util.ts";

/** Spans in one transaction. The server answers others between two of them. */
const CHUNK = 100;
const SWEEP_CHUNK = 1_000;
/** What a span takes with its indexes, besides its texts. Measured: see docs/backend-traces.md. */
const SPAN_BYTES = 140;
const OTHER_OPERATIONS = "(other operations)";
/** Refused requests are written down this often, so that a flood of them does not write each time. */
const FLUSH_MS = 10_000;
const [SERVER, CONSUMER] = [2, 5];

type Counts<K extends string> = Partial<Record<K, number>>;
const add = <K extends string>(into: Counts<K>, key: K, n = 1) => {
  if (n > 0) into[key] = (into[key] ?? 0) + n;
};
const merge = <K extends string>(into: Counts<K>, from: Counts<K>) => {
  for (const [key, n] of Object.entries(from) as [K, number][]) add(into, key, n);
  return into;
};

export interface Stored {
  /** Now in the database, whether they came now or before. */
  readonly accepted: number;
  readonly repeated: number;
  readonly rejected: Counts<Rejection>;
}

export const createBackendTraces = (
  db: DB,
  {
    config,
    credentials,
    limits,
    hiddenKeys,
    now,
  }: {
    config: BackendConfig;
    credentials: BackendCredentials;
    limits: BackendLimits;
    /** Extra names that an app chose to redact. */
    hiddenKeys: (appId: string) => readonly string[];
    now: () => number;
  },
) => {
  const maxBytes = config.megabytes * 1_000_000;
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
    used: db.prepare(
      `SELECT COALESCE(SUM(bytes), 0) server, COALESCE(SUM(CASE WHEN app_id = ?1 THEN bytes END), 0) app,
         EXISTS (SELECT 1 FROM backend_credentials WHERE app_id <> ?1) shared FROM backend_sources`,
    ),
    intake: db.prepare("SELECT * FROM backend_intake WHERE credential_id = ? AND day = ?"),
    saveIntake: db.prepare(
      `INSERT INTO backend_intake (credential_id, app_id, day, requests, accepted, repeated, rejected, refused, accepted_at,
         problem_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (credential_id, day) DO UPDATE SET requests = excluded.requests, accepted = excluded.accepted,
         repeated = excluded.repeated, rejected = excluded.rejected, refused = excluded.refused,
         accepted_at = excluded.accepted_at, problem_at = excluded.problem_at`,
    ),
    credential: db.prepare("SELECT 1 FROM backend_credentials WHERE id = ?"),
  };

  // ───────── What came ─────────

  type IntakeRow = {
    requests: number;
    accepted: number;
    repeated: number;
    rejected: string;
    refused: string;
    accepted_at: number | null;
    problem_at: number | null;
  };
  type Pending = { appId: string; refused: Counts<Refusal>; at: number; savedAt: number };
  const pending = new Map<string, Pending>();

  /** Adds to the counts of today, with what was refused since the last time. */
  const note = (credentialId: string, appId: string, stored: Stored | null) =>
    tx(db, () => {
      const waiting = pending.get(credentialId);
      if (waiting) pending.set(credentialId, { ...waiting, refused: {}, savedAt: now() });
      // Revoked meanwhile: its counts went with it.
      if (!q.credential.get(credentialId)) return void pending.delete(credentialId);
      const day = Math.floor(now() / DAY);
      const row = q.intake.get(credentialId, day) as IntakeRow | undefined;
      const rejected = merge(parse<Counts<Rejection>>(row?.rejected) ?? {}, stored?.rejected ?? {});
      const refused = merge(parse<Counts<Refusal>>(row?.refused) ?? {}, waiting?.refused ?? {});
      const refusedAt = Object.keys(waiting?.refused ?? {}).length > 0 ? waiting!.at : null;
      const problemAt = Object.keys(stored?.rejected ?? {}).length > 0 ? now() : refusedAt;
      q.saveIntake.run(
        credentialId,
        appId,
        day,
        (row?.requests ?? 0) + (stored ? 1 : 0),
        (row?.accepted ?? 0) + (stored?.accepted ?? 0),
        (row?.repeated ?? 0) + (stored?.repeated ?? 0),
        JSON.stringify(rejected),
        JSON.stringify(refused),
        stored && stored.accepted > 0 ? now() : (row?.accepted_at ?? null),
        problemAt ?? row?.problem_at ?? null,
      );
    });

  const refuse = (sender: CredentialRow, reason: Refusal) => {
    const p = pending.get(sender.id) ?? { appId: sender.app_id, refused: {}, at: 0, savedAt: Number.NEGATIVE_INFINITY };
    add(p.refused, reason);
    p.at = now();
    pending.set(sender.id, p);
    if (Math.abs(p.at - p.savedAt) >= FLUSH_MS) note(sender.id, sender.app_id, null);
  };

  // ───────── Storing ─────────

  /** An app may take it all, or half when another one also has a credential. */
  const storageOf = (appId: string): BackendTelemetry["storage"] => {
    const used = q.used.get(appId) as { server: number; app: number; shared: number };
    const allowed = used.shared ? maxBytes / 2 : maxBytes;
    const share = Math.max(used.server / maxBytes, used.app / allowed);
    const state = share >= 1 ? "full" : share >= 0.8 ? "nearly_full" : "ok";
    return { state, bytes: used.app, serverBytes: used.server, maxBytes: allowed };
  };

  /** Where the spans of a resource go, or why they do not go anywhere. */
  const sourceFor = (sender: Sender, group: SpanGroup) => {
    const said = readResource(group.resource);
    if (said.environment !== null && said.environment !== sender.environment) return "other_environment";
    // What an SDK says when nobody gave it a name.
    const unnamed = said.service === null || /^unknown_service(?::|$)/.test(said.service);
    if (sender.service !== null && !unnamed && said.service !== sender.service) return "other_service";
    const service = sender.service ?? said.service;
    if (service === null) return "no_service";
    if (!IDENTIFIER.test(service)) return "invalid_service";
    return { service, version: said.version };
  };

  /** Stores a request that was read, and pauses often. Answers null when the credential was revoked meanwhile. */
  const store = function* (sender: Sender, request: TraceRequest): Generator<void, Stored | null> {
    const at = now();
    const [oldest, newest] = [(at - config.days * DAY) * 1_000, (at + LIMITS.aheadMs) * 1_000];
    const full = storageOf(sender.app_id).state === "full";
    const fields: readonly Field[] = fieldsFor(hiddenKeys(sender.app_id));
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
      return Number(changes) > 0 ? SPAN_BYTES + (attributes?.length ?? 0) + (version?.length ?? 0) : 0;
    };

    let [accepted, repeated] = [0, 0];
    /** Null when the credential is gone. */
    const storeChunk = (group: { service: string; version: string | null }, spans: readonly Span[]) =>
      tx(db, () => {
        if (!credentials.use(sender)) return false;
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
      const source = sourceFor(sender, group);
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
    const stored = { accepted, repeated, rejected };
    // An empty request is valid, and whoever looks for an old secret wants to see one that only sends what is refused.
    if (accepted === 0) credentials.use(sender);
    note(sender.id, sender.app_id, stored);
    return stored;
  };

  // ───────── What there is ─────────

  type SourceRow = {
    environment: string;
    service: string;
    service_id: string | null;
    spans: number;
    operations: number;
    first_seen: number;
    last_seen: number;
  };

  const status = (appId: string): BackendTelemetry => {
    for (const [id, p] of pending) if (p.appId === appId && Object.keys(p.refused).length > 0) note(id, appId, null);
    const today = Math.floor(now() / DAY);
    const days = db.prepare("SELECT * FROM backend_intake WHERE app_id = ? AND day > ?").all(appId, today - 30) as (IntakeRow & {
      day: number;
    })[];
    const week: Intake = { requests: 0, accepted: 0, repeated: 0, rejected: {}, refused: {} };
    for (const row of days.filter((d) => d.day > today - 7)) {
      week.requests += row.requests;
      week.accepted += row.accepted;
      week.repeated += row.repeated;
      merge(week.rejected, parse<Counts<Rejection>>(row.rejected) ?? {});
      merge(week.refused, parse<Counts<Refusal>>(row.refused) ?? {});
    }
    const latest = (key: "accepted_at" | "problem_at") => Math.max(0, ...days.map((d) => d[key] ?? 0)) || null;
    const sources = db
      .prepare(
        `SELECT s.*, (SELECT id FROM services x WHERE x.app_id = s.app_id AND x.environment = s.environment AND x.name = s.service)
           service_id, (SELECT COUNT(*) FROM backend_operations o WHERE o.source_id = s.id) operations
         FROM backend_sources s WHERE s.app_id = ? ORDER BY s.environment, s.service`,
      )
      .all(appId) as SourceRow[];
    return {
      enabled: config.enabled,
      credentials: credentials.list(appId).length,
      retentionDays: config.days,
      limits: {
        spansPerMinute: limits.rates,
        spansPerRequest: OTLP_LIMITS.spans,
        bodyBytes: LIMITS.bodyBytes,
        decompressedBytes: LIMITS.decompressedBytes,
        services: LIMITS.sourcesPerApp,
        operationsPerService: LIMITS.operationsPerSource,
      },
      storage: storageOf(appId),
      lastAcceptedAt: latest("accepted_at"),
      lastProblemAt: latest("problem_at"),
      week,
      sources: sources.map((s) => ({
        environment: s.environment,
        service: s.service,
        serviceId: s.service_id,
        spans: s.spans,
        operations: s.operations,
        firstSeenAt: s.first_seen,
        lastSeenAt: s.last_seen,
      })),
    };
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
      db.prepare("DELETE FROM backend_intake WHERE day < ?").run(Math.floor(now() / DAY) - LIMITS.intakeDays);
    });
    return total;
  };

  return { store, refuse, status, sweep };
};
export type BackendTraces = ReturnType<typeof createBackendTraces>;

/** Deletes the spans of an app, a little at a time. Its credentials go first, so that nothing more arrives. */
export const eraseBackendTraces = function* (db: DB, appId: string): Generator<void, void> {
  db.prepare("DELETE FROM backend_credentials WHERE app_id = ?").run(appId);
  const sources = (db.prepare("SELECT id FROM backend_sources WHERE app_id = ?").all(appId) as { id: number }[]).map((s) => s.id);
  if (sources.length === 0) return;
  const { last } = db.prepare("SELECT COALESCE(MAX(id), 0) last FROM backend_spans").get() as { last: number };
  // No index has every span by its source, because only this would use it.
  const chunk = db.prepare(
    "DELETE FROM backend_spans WHERE id > ? AND id <= ? AND source_id IN (SELECT value FROM json_each(?))",
  );
  for (let from = 0; from < last; from += 5_000) {
    chunk.run(from, from + 5_000, JSON.stringify(sources));
    yield;
  }
  db.prepare("DELETE FROM backend_sources WHERE app_id = ?").run(appId);
};
