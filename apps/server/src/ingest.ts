import { z } from "zod";
import { type DB, json, parse, tx } from "./db.ts";
import { CAMPAIGN_EVENT, sanitizeCampaign } from "./attribution.ts";
import { isAutocaptureEvent, sanitizeAutocapture } from "./autocapture.ts";
import { CONTEXT_MARKS, CONTEXT_SQL, contextSchema, contextValues } from "./execution-context.ts";
import { fingerprintOf } from "./fingerprint.ts";
import { nowMillis, DAY, shortId } from "./util.ts";

// ───────── SDK contract (same limits as packages/sdk/src/sanitize.ts) ─────────

const id = z.string().min(1).max(100);
const str = (max: number) => z.string().max(max);
const record = z.record(z.string(), z.unknown());

const base = {
  id,
  ts: z.number().int().positive(),
  sessionId: id.optional(),
  userId: str(200).optional(),
  anonymousId: id.optional(),
  ctx: contextSchema.optional(),
};

/** W3C trace context identifiers: lowercase hex, never all zeros. */
const traceId = z.string().regex(/^(?!0{32}$)[0-9a-f]{32}$/);
const spanId = z.string().regex(/^(?!0{16}$)[0-9a-f]{16}$/);

const breadcrumb = z.object({ ts: z.number(), category: str(40), message: str(300), data: record.optional() });

export const eventSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("track"), name: str(120).min(1), props: record.optional() }),
  z.object({ ...base, kind: z.literal("screen"), name: str(120).min(1), props: record.optional() }),
  z.object({ ...base, kind: z.literal("session_start") }),
  z.object({ ...base, kind: z.literal("session_end"), durationMs: z.number().min(0) }),
  z.object({
    ...base,
    kind: z.literal("perf"),
    name: str(120).min(1),
    value: z.number(),
    unit: z.enum(["ms", "score", "bytes", "count"]),
    attrs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    /** Optional span fields. A span ends at `ts` and lasts `value` milliseconds. */
    traceId: traceId.optional(),
    spanId: spanId.optional(),
    parentSpanId: spanId.optional(),
    status: z.enum(["ok", "error"]).optional(),
    /** In a request of an app that lists origins: whether the SDK gave it a `traceparent`. */
    propagated: z.boolean().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal("error"),
    type: str(200),
    message: str(4000),
    stack: str(32_000).optional(),
    fatal: z.boolean(),
    handled: z.boolean().default(true),
    tags: z.record(z.string(), z.string()).optional(),
    extra: record.optional(),
    fingerprint: str(200).optional(),
    breadcrumbs: z.array(breadcrumb).max(100).optional(),
  }),
  z.object({ ...base, kind: z.literal("identify"), traits: record.optional() }),
  z.object({ ...base, kind: z.literal("alias"), provider: z.literal("revenuecat"), externalId: str(200).min(1) }),
]);

export type IngestEvent = z.infer<typeof eventSchema>;

type PerfAttrs = Record<string, string | number | boolean>;
/**
 * Request paths and URLs never keep their query string or fragment, even from clients that skip the SDK's
 * normalization: they often carry tokens, emails or search terms.
 */
export const withoutQueries = (attrs: PerfAttrs | undefined): PerfAttrs | undefined => {
  if (!attrs) return attrs;
  const out: PerfAttrs = {};
  for (const [k, v] of Object.entries(attrs))
    out[k] = (k === "path" || k === "url") && typeof v === "string" ? v.split(/[?#]/)[0]! : v;
  return out;
};

export const batchSchema = z.object({
  device: record.optional(),
  events: z.array(z.unknown()).max(200),
});

export const feedbackSchema = z.object({
  id,
  kind: z.enum(["bug", "idea", "other"]),
  message: z.string().trim().min(1, "Message cannot be empty").max(10_000),
  email: str(200).optional(),
  screenshot: z.string().max(8_000_000).optional(),
  userId: str(200).optional(),
  anonymousId: id.optional(),
  sessionId: id.optional(),
  appVersion: str(80).optional(),
  platform: str(80).optional(),
  metadata: record.default({}),
});

// ───────── Processing ─────────

type Scrubber = <T>(value: T) => T;

/** A new or regressed issue, as outbound alerts see it. */
export interface IssueEvent {
  appId: string;
  issueId: string;
  kind: "new_issue" | "regression";
  eventId: string;
  type: string;
  message: string;
  culprit: string | null;
  release: string | null;
  fatal: boolean;
}
const keep: Scrubber = (value) => value;

export const createIngest = (
  db: DB,
  opts: {
    maxAgeMs?: number;
    /** Returns the app's scrubber for personal data (see privacy.ts). Defaults to storing data as sent. */
    scrubberFor?: (appId: string) => Scrubber;
    /** Called inside the ingest transaction when an error opens a new issue or reopens a resolved one. */
    onIssue?: (event: IssueEvent) => void;
  } = {},
) => {
  /** Events with an absurd date (a wrong device clock) are clamped to [now - 30 days, now + 1 h]. */
  const maxAge = opts.maxAgeMs ?? 30 * DAY;
  const clampTs = (ts: number, now: number) => Math.min(Math.max(ts, now - maxAge), now + 3_600_000);

  const q = {
    identity: db.prepare("SELECT user_id FROM identities WHERE app_id = ? AND anonymous_id = ?"),
    upsertIdentity: db.prepare(
      `INSERT INTO identities (app_id, anonymous_id, user_id, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (app_id, anonymous_id) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at`,
    ),
    // Once identified, what someone did while anonymous counts for the user.
    backfillEvents: db.prepare("UPDATE events SET user_key = ? WHERE app_id = ? AND anonymous_id = ? AND user_key = ?"),
    backfillSessions: db.prepare("UPDATE sessions SET user_key = ? WHERE app_id = ? AND anonymous_id = ? AND user_key = ?"),
    backfillRevenue: db.prepare("UPDATE revenue_events SET user_key = ? WHERE app_id = ? AND user_key = ?"),
    upsertUser: db.prepare(
      `INSERT INTO users (app_id, user_id, traits, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (app_id, user_id) DO UPDATE SET
         traits = COALESCE(json_patch(COALESCE(users.traits, '{}'), excluded.traits), users.traits),
         last_seen = MAX(users.last_seen, excluded.last_seen)`,
    ),
    insertEvent: db.prepare(
      `INSERT OR IGNORE INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, user_id, anonymous_id, platform, app_version, props, ${CONTEXT_SQL})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CONTEXT_MARKS})`,
    ),
    touchSession: db.prepare(
      `INSERT INTO sessions (app_id, id, user_key, user_id, anonymous_id, platform, app_version, started_at, last_seen, ${CONTEXT_SQL}, events)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${CONTEXT_MARKS}, 0)
       ON CONFLICT (app_id, id) DO UPDATE SET
         started_at = MIN(sessions.started_at, excluded.started_at),
         last_seen = MAX(sessions.last_seen, excluded.last_seen),
         user_key = CASE WHEN excluded.user_id IS NOT NULL THEN excluded.user_key ELSE sessions.user_key END,
         user_id = COALESCE(excluded.user_id, sessions.user_id)`,
    ),
    // Counted only when the event row is new, so a redelivered batch does not inflate the session.
    countSessionEvent: db.prepare("UPDATE sessions SET events = events + 1 WHERE app_id = ? AND id = ?"),
    sessionDuration: db.prepare("UPDATE sessions SET duration_ms = MAX(duration_ms, ?) WHERE app_id = ? AND id = ?"),
    crashSession: db.prepare("UPDATE sessions SET crashed = 1 WHERE app_id = ? AND id = ?"),
    issueByFp: db.prepare("SELECT id, status FROM issues WHERE app_id = ? AND fingerprint = ?"),
    insertIssue: db.prepare(
      `INSERT INTO issues (id, app_id, fingerprint, type, message, culprit, first_seen, last_seen, count, fatal_count, first_release, last_release)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    ),
    insertError: db.prepare(
      `INSERT OR IGNORE INTO errors (id, app_id, issue_id, ts, type, message, stack, fatal, handled, session_id, user_key, platform, app_version, tags, extra, breadcrumbs, device, ${CONTEXT_SQL})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CONTEXT_MARKS})`,
    ),
    // Batches can arrive out of order (offline queues, retries), so each bound only moves outward.
    // SET expressions read the row as it was before the update.
    bumpIssue: db.prepare(
      `UPDATE issues SET count = count + 1, fatal_count = fatal_count + ?1,
         first_release = CASE WHEN ?2 < first_seen THEN COALESCE(?3, first_release) ELSE first_release END,
         last_release = CASE WHEN ?2 >= last_seen THEN COALESCE(?3, last_release) ELSE last_release END,
         first_seen = MIN(first_seen, ?2), last_seen = MAX(last_seen, ?2),
         status = CASE WHEN status = 'resolved' THEN 'regressed' ELSE status END
       WHERE id = ?4`,
    ),
    insertPerf: db.prepare(
      `INSERT OR IGNORE INTO perf (id, app_id, ts, name, value, unit, session_id, user_key, platform, app_version, attrs, trace_id, span_id, parent_span_id, status, propagated, ${CONTEXT_SQL})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CONTEXT_MARKS})`,
    ),
    upsertAlias: db.prepare(
      `INSERT INTO rc_aliases (app_id, rc_app_user_id, user_key, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (app_id, rc_app_user_id) DO UPDATE SET user_key = excluded.user_key, updated_at = excluded.updated_at`,
    ),
    insertFeedback: db.prepare(
      `INSERT OR IGNORE INTO feedback (id, app_id, kind, message, email, screenshot, user_key, session_id, platform, app_version, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
  };

  /** User key for counting: the userId, else the user already linked to the anonymous ID, else "anon:<id>". */
  const userKeyOf = (appId: string, e: { userId?: string | undefined; anonymousId?: string | undefined }): string | null => {
    if (e.userId) return e.userId;
    if (!e.anonymousId) return null;
    const row = q.identity.get(appId, e.anonymousId) as { user_id: string } | undefined;
    return row?.user_id ?? `anon:${e.anonymousId}`;
  };

  const linkIdentity = (appId: string, anonymousId: string, userId: string, now: number) => {
    const existing = q.identity.get(appId, anonymousId) as { user_id: string } | undefined;
    if (existing?.user_id === userId) return;
    q.upsertIdentity.run(appId, anonymousId, userId, now);
    const anonKey = `anon:${anonymousId}`;
    q.backfillEvents.run(userId, appId, anonymousId, anonKey);
    q.backfillSessions.run(userId, appId, anonymousId, anonKey);
    q.backfillRevenue.run(userId, appId, anonKey);
    for (const table of ["rc_aliases", "errors", "perf", "feedback", "survey_responses"]) {
      db.prepare(`UPDATE ${table} SET user_key=? WHERE app_id=? AND user_key=?`).run(userId, appId, anonKey);
    }
  };

  const ingestEvents = (appId: string, device: Record<string, unknown> | undefined, raw: unknown[]) => {
    const now = nowMillis();
    let droppedProps = 0;
    let accepted = 0;
    let rejected = 0;
    const events: IngestEvent[] = [];
    // Scrubbing runs after validation and keeps IDs, so it never changes which events are accepted.
    const clean = opts.scrubberFor?.(appId) ?? keep;
    for (const item of raw) {
      const parsed = eventSchema.safeParse(item);
      if (!parsed.success) {
        rejected++;
        continue;
      }
      const event = parsed.data;
      if (event.kind === "track" && isAutocaptureEvent(event.name)) {
        // Filter before scrubbing so an email is dropped rather than stored masked.
        const props = sanitizeAutocapture(event.name, event.props);
        droppedProps += Object.keys(event.props ?? {}).length - Object.keys(props).length;
        events.push(clean({ ...event, props }));
        continue;
      }
      events.push(clean(event));
    }
    const deviceInfo = device && clean(device);
    // Identities first, so events in the same batch already count for the user.
    events.sort((a, b) => (a.kind === "identify" ? -1 : 0) - (b.kind === "identify" ? -1 : 0) || a.ts - b.ts);

    tx(db, () => {
      for (const e of events) {
        const ts = clampTs(e.ts, now);
        if (e.userId && e.anonymousId) linkIdentity(appId, e.anonymousId, e.userId, now);
        const userKey = userKeyOf(appId, e);
        const platform = e.ctx?.platform ?? null;
        const version = e.ctx?.appVersion ?? null;
        const context = contextValues(e.ctx);
        if (e.sessionId && e.kind !== "alias") {
          q.touchSession.run(
            appId,
            e.sessionId,
            userKey,
            e.userId ?? null,
            e.anonymousId ?? null,
            platform,
            version,
            ts,
            ts,
            ...context,
          );
        }
        switch (e.kind) {
          case "track":
          case "screen": {
            let props = e.props;
            if (e.kind === "track" && e.name === CAMPAIGN_EVENT) {
              props = sanitizeCampaign(e.props) ?? {};
              droppedProps += Object.keys(e.props ?? {}).length - Object.keys(props).length;
            }
            const inserted = q.insertEvent.run(
              e.id,
              appId,
              e.kind,
              e.name,
              ts,
              now,
              e.sessionId ?? null,
              userKey,
              e.userId ?? null,
              e.anonymousId ?? null,
              platform,
              version,
              json(props),
              ...context,
            );
            if (inserted.changes > 0 && e.sessionId) q.countSessionEvent.run(appId, e.sessionId);
            break;
          }
          case "session_start":
            break; // touchSession already created it
          case "session_end":
            if (e.sessionId) q.sessionDuration.run(Math.round(e.durationMs), appId, e.sessionId);
            break;
          case "perf":
            q.insertPerf.run(
              e.id,
              appId,
              ts,
              e.name,
              e.value,
              e.unit,
              e.sessionId ?? null,
              userKey,
              platform,
              version,
              json(withoutQueries(e.attrs)),
              e.traceId && e.spanId ? e.traceId : null,
              e.traceId && e.spanId ? e.spanId : null,
              e.traceId && e.spanId ? (e.parentSpanId ?? null) : null,
              e.status ?? null,
              e.propagated === undefined ? null : Number(e.propagated),
              ...context,
            );
            break;
          case "identify":
            if (e.userId) q.upsertUser.run(appId, e.userId, json(e.traits ?? {}), ts, ts);
            break;
          case "alias":
            if (userKey) {
              q.upsertAlias.run(appId, e.externalId, userKey, now);
              q.backfillRevenue.run(userKey, appId, e.externalId);
            }
            break;
          case "error": {
            const { fingerprint, culprit } = fingerprintOf(e);
            let issue = q.issueByFp.get(appId, fingerprint) as { id: string; status: string } | undefined;
            const isNew = !issue;
            if (!issue) {
              issue = { id: shortId(), status: "open" };
              q.insertIssue.run(issue.id, appId, fingerprint, e.type, e.message.slice(0, 500), culprit, ts, ts, version, version);
            }
            const inserted = q.insertError.run(
              e.id,
              appId,
              issue.id,
              ts,
              e.type,
              e.message,
              e.stack ?? null,
              e.fatal ? 1 : 0,
              e.handled ? 1 : 0,
              e.sessionId ?? null,
              userKey,
              platform,
              version,
              json({ ...e.tags, updateId: e.ctx?.updateId, build: e.ctx?.buildNumber }),
              json(e.extra),
              json(e.breadcrumbs),
              json(deviceInfo),
              ...context,
            );
            if (inserted.changes > 0) {
              q.bumpIssue.run(e.fatal ? 1 : 0, ts, version, issue.id);
              if (isNew || issue.status === "resolved")
                opts.onIssue?.({
                  appId,
                  issueId: issue.id,
                  kind: isNew ? "new_issue" : "regression",
                  eventId: e.id,
                  type: e.type,
                  message: e.message,
                  culprit,
                  release: version,
                  fatal: e.fatal,
                });
            }
            if (e.fatal && e.sessionId) q.crashSession.run(appId, e.sessionId);
            break;
          }
        }
        accepted++;
      }
    });
    return { accepted, rejected, droppedProps };
  };

  const ingestFeedback = (appId: string, f: z.infer<typeof feedbackSchema>) => {
    const now = nowMillis();
    // The message and contact email are what the person chose to send; only the metadata is scrubbed.
    const clean = opts.scrubberFor?.(appId) ?? keep;
    q.insertFeedback.run(
      f.id,
      appId,
      f.kind,
      f.message,
      f.email ?? null,
      f.screenshot ?? null,
      userKeyOf(appId, f),
      f.sessionId ?? null,
      f.platform ?? null,
      f.appVersion ?? null,
      json(clean(f.metadata)),
      now,
    );
    return { id: f.id };
  };

  return { ingestEvents, ingestFeedback, userKeyOf };
};

export { parse };
