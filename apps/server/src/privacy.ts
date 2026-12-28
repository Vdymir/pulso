// Per-app privacy: server-side scrubbing of personal data at ingest, retention limits and user data export.
//
// The SDKs already redact on the device, but older SDKs, clients built with `redact: false` and direct
// HTTP callers do not. Scrubbing again on the server is idempotent and protects every client at once.
import { Effect } from "effect";
import { z } from "zod";
import { type DB, parse, snapshot } from "./db.ts";
import { userKeys } from "./erase.ts";
import { nowMillis, DAY } from "./util.ts";

/** Keys whose values are always replaced, whatever they hold. Same list as the SDKs. */
const SECRET_KEY = /password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card/i;
/** Identifier fields that must survive scrubbing so events still join to users and sessions. */
const ID_KEYS = new Set(["id", "userId", "anonymousId", "externalId", "sessionId", "traceId", "spanId", "parentSpanId"]);
const REDACTED = "[redacted]";

/**
 * The end of an email and of a JWT is optional, so that a long word without it is read once. When it is required, the
 * search starts again at each character of the word, and its cost grows with the square of the length.
 */
const EMAIL = /[\w.+-]+(@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})?/gi;
const BEARER = /Bearer\s+[^\s"']+/gi;
const QUERY_SECRET = /([?&](?:token|key|password|secret|access_token|api_key)=)[^&\s"']+/gi;
const JWT = /\beyJ[\w-]{5,}(\.[\w-]{5,}\.[\w-]{5,})?/g;
/**
 * 13 to 19 digits, optionally grouped by spaces or dashes, that pass the Luhn check and look like a card.
 * UUIDs match first so their digit groups, such as Mach-O image UUIDs in native stacks, stay intact.
 */
const CARD = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b(?:\d[ -]?){12,18}\d\b/gi;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const luhn = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
};
const looksLikeCard = (match: string) => {
  const digits = match.replace(/[ -]/g, "");
  // Known card prefixes keep timestamps and other long numbers out.
  return /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|6(?:011|5\d\d)\d{12,15})$/.test(digits) && luhn(digits);
};

/** Removes emails, bearer tokens, secrets in URLs, JWTs and card numbers from free text. */
export const scrubText = (text: string): string =>
  (text.includes("@") ? text.replace(EMAIL, (word, end) => (end ? "[email]" : word)) : text)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(QUERY_SECRET, `$1${REDACTED}`)
    .replace(JWT, (word, end) => (end ? "[jwt]" : word))
    .replace(CARD, (m) => (!UUID.test(m) && looksLikeCard(m) ? "[card]" : m));

/**
 * Returns a scrubbed copy of a JSON value. Values under a sensitive key (built-in list or `extraKeys`,
 * matched case-insensitively as substrings) become "[redacted]"; other strings go through `scrubText`.
 */
export const scrub = <T>(value: T, extraKeys: readonly string[] = []): T => {
  const extra = extraKeys.map((k) => k.toLowerCase());
  const sensitive = (key: string) => SECRET_KEY.test(key) || extra.some((k) => key.toLowerCase().includes(k));
  const walk = (v: unknown, key: string): unknown => {
    if (key && !ID_KEYS.has(key) && sensitive(key) && v !== null && v !== undefined) return REDACTED;
    if (typeof v === "string") return ID_KEYS.has(key) ? v : scrubText(v);
    if (Array.isArray(v)) return v.map((item) => walk(item, ""));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
    return v;
  };
  return walk(value, "") as T;
};

// ───────── Settings ─────────

const days = z.number().int().min(7).max(3650).nullable();
export const privacySchema = z.object({
  /** Scrub personal data on the server before storing it. */
  scrub: z.boolean(),
  /** Extra property names to redact, such as "address" or "dni". */
  scrubKeys: z
    .array(
      z
        .string()
        .trim()
        .min(2)
        .max(60)
        .regex(/^[\w.-]+$/),
    )
    .max(50),
  /** Days to keep each kind of data, or null to keep it until it is deleted by hand. */
  retention: z.object({
    analyticsDays: days,
    errorsDays: days,
    feedbackDays: days,
    screenshotDays: days,
    revenueDays: days,
  }),
});
export type PrivacySettings = z.infer<typeof privacySchema>;

/** Scrubbing is on by default; nothing expires until a retention period is chosen. */
export const DEFAULT_PRIVACY: PrivacySettings = {
  scrub: true,
  scrubKeys: [],
  retention: { analyticsDays: null, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
};

type PrivacyRow = {
  app_id: string;
  scrub: number;
  scrub_keys: string;
  analytics_days: number | null;
  errors_days: number | null;
  feedback_days: number | null;
  screenshot_days: number | null;
  revenue_days: number | null;
  last_sweep_at: number | null;
};

const fromRow = (r: PrivacyRow | undefined): PrivacySettings & { lastSweepAt: number | null } =>
  r
    ? {
        scrub: r.scrub === 1,
        scrubKeys: parse<string[]>(r.scrub_keys) ?? [],
        retention: {
          analyticsDays: r.analytics_days,
          errorsDays: r.errors_days,
          feedbackDays: r.feedback_days,
          screenshotDays: r.screenshot_days,
          revenueDays: r.revenue_days,
        },
        lastSweepAt: r.last_sweep_at,
      }
    : { ...DEFAULT_PRIVACY, lastSweepAt: null };

export type SweepResult = Record<
  "events" | "sessions" | "perf" | "users" | "surveyResponses" | "errors" | "issues" | "feedback" | "screenshots" | "revenue",
  number
>;

/** Deletes in chunks so one sweep never holds the write lock for long. A sweep pauses after each full one. */
const CHUNK = 5_000;

export const createPrivacy = (db: DB, now: () => number = nowMillis) => {
  const rowOf = db.prepare("SELECT * FROM app_privacy WHERE app_id = ?");

  const settings = (appId: string) => fromRow(rowOf.get(appId) as PrivacyRow | undefined);

  const save = (appId: string, s: PrivacySettings) => {
    const r = s.retention;
    db.prepare(
      `INSERT INTO app_privacy (app_id, scrub, scrub_keys, analytics_days, errors_days, feedback_days, screenshot_days, revenue_days, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id) DO UPDATE SET scrub = excluded.scrub, scrub_keys = excluded.scrub_keys,
         analytics_days = excluded.analytics_days, errors_days = excluded.errors_days, feedback_days = excluded.feedback_days,
         screenshot_days = excluded.screenshot_days, revenue_days = excluded.revenue_days, updated_at = excluded.updated_at`,
    ).run(
      appId,
      s.scrub ? 1 : 0,
      JSON.stringify([...new Set(s.scrubKeys.map((k) => k.toLowerCase()))]),
      r.analyticsDays,
      r.errorsDays,
      r.feedbackDays,
      r.screenshotDays,
      r.revenueDays,
      now(),
    );
    return settings(appId);
  };

  /** The scrubber ingest applies to an app's data, or identity when scrubbing is off. */
  const scrubberFor = (appId: string): (<T>(value: T) => T) => {
    const s = settings(appId);
    return s.scrub ? (value) => scrub(value, s.scrubKeys) : (value) => value;
  };

  const deleteOlder = function* (table: string, column: string, appId: string, cutoff: number): Generator<void, number> {
    const stmt = db.prepare(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE app_id = ? AND ${column} < ? LIMIT ${CHUNK})`,
    );
    let total = 0;
    for (;;) {
      const n = Number(stmt.run(appId, cutoff).changes);
      total += n;
      if (n < CHUNK) return total;
      yield;
    }
  };

  /** Applies one app's retention periods. The first sweep of a large app deletes for long, so it can be paused. */
  const sweepSteps = function* (appId: string): Generator<void, SweepResult> {
    const { retention: r } = settings(appId);
    const at = now();
    const cutoff = (d: number | null) => (d === null ? null : at - d * DAY);
    const result: SweepResult = {
      events: 0,
      sessions: 0,
      perf: 0,
      users: 0,
      surveyResponses: 0,
      errors: 0,
      issues: 0,
      feedback: 0,
      screenshots: 0,
      revenue: 0,
    };
    const analytics = cutoff(r.analyticsDays);
    if (analytics !== null) {
      result.events = yield* deleteOlder("events", "ts", appId, analytics);
      result.sessions = yield* deleteOlder("sessions", "last_seen", appId, analytics);
      result.perf = yield* deleteOlder("perf", "ts", appId, analytics);
      result.users = yield* deleteOlder("users", "last_seen", appId, analytics);
      // Survey answers are kept like the events they come with.
      result.surveyResponses = yield* deleteOlder("survey_responses", "ts", appId, analytics);
      yield* deleteOlder("identities", "updated_at", appId, analytics);
    }
    const errors = cutoff(r.errorsDays);
    if (errors !== null) {
      result.errors = yield* deleteOlder("errors", "ts", appId, errors);
      // Issue rows only keep counters, but one with no error left has nothing to show.
      result.issues = Number(
        db
          .prepare(
            "DELETE FROM issues WHERE app_id = ? AND last_seen < ? AND NOT EXISTS (SELECT 1 FROM errors WHERE errors.issue_id = issues.id)",
          )
          .run(appId, errors).changes,
      );
    }
    const feedback = cutoff(r.feedbackDays);
    if (feedback !== null) result.feedback = yield* deleteOlder("feedback", "created_at", appId, feedback);
    const screenshots = cutoff(r.screenshotDays);
    if (screenshots !== null)
      result.screenshots = Number(
        db
          .prepare("UPDATE feedback SET screenshot = NULL WHERE app_id = ? AND created_at < ? AND screenshot IS NOT NULL")
          .run(appId, screenshots).changes,
      );
    const revenue = cutoff(r.revenueDays);
    if (revenue !== null) {
      result.revenue = yield* deleteOlder("revenue_events", "ts", appId, revenue);
      yield* deleteOlder("rc_aliases", "updated_at", appId, revenue);
    }
    db.prepare("UPDATE app_privacy SET last_sweep_at = ? WHERE app_id = ?").run(at, appId);
    return result;
  };

  /** Runs a sweep, letting the server answer other requests at each pause. */
  const sweepApp = Effect.fn("privacy.sweepApp")(function* (appId: string) {
    const steps = sweepSteps(appId);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      yield* Effect.yieldNow;
    }
  });

  /** Applies retention to every app that has a privacy row. Runs hourly in the server. */
  const sweep = Effect.fn("privacy.sweep")(function* () {
    const ids = (db.prepare("SELECT app_id FROM app_privacy").all() as { app_id: string }[]).map((r) => r.app_id);
    for (const id of ids) yield* sweepApp(id);
  });

  /** Everything Pulso stores about one user of one app, for access and portability requests. */
  const exportUser = (appId: string, userId: string) =>
    snapshot(db, () => {
      const keys = [...userKeys(db, appId, userId)];
      const marks = keys.map(() => "?").join(",");
      const rows = (sql: string, ...args: (string | number)[]) =>
        (db.prepare(sql).all(...args) as Record<string, unknown>[]).map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [
              k,
              typeof v === "string" &&
              ["props", "traits", "tags", "extra", "breadcrumbs", "device", "attrs", "metadata", "answers"].includes(k)
                ? parse(v)
                : v,
            ]),
          ),
        );
      return {
        app: appId,
        user: userId,
        exportedAt: now(),
        profile:
          rows("SELECT user_id, traits, first_seen, last_seen FROM users WHERE app_id = ? AND user_id = ?", appId, userId)[0] ??
          null,
        anonymousIds: rows("SELECT anonymous_id, updated_at FROM identities WHERE app_id = ? AND user_id = ?", appId, userId),
        sessions: rows(
          `SELECT id, user_id, anonymous_id, platform, app_version, started_at, last_seen, duration_ms, events, crashed
           FROM sessions WHERE app_id = ? AND user_key IN (${marks}) ORDER BY started_at`,
          appId,
          ...keys,
        ),
        events: rows(
          `SELECT id, kind, name, ts, session_id, user_id, anonymous_id, platform, app_version, props
           FROM events WHERE app_id = ? AND user_key IN (${marks}) ORDER BY ts`,
          appId,
          ...keys,
        ),
        errors: rows(
          `SELECT id, issue_id, ts, type, message, stack, fatal, handled, session_id, platform, app_version, tags, extra, breadcrumbs, device
           FROM errors WHERE app_id = ? AND user_key IN (${marks}) ORDER BY ts`,
          appId,
          ...keys,
        ),
        performance: rows(
          `SELECT id, ts, name, value, unit, session_id, platform, app_version, update_id, attrs
           FROM perf WHERE app_id = ? AND user_key IN (${marks}) ORDER BY ts`,
          appId,
          ...keys,
        ),
        feedback: rows(
          `SELECT id, kind, message, email, screenshot IS NOT NULL has_screenshot, session_id, platform, app_version, metadata, status, created_at
           FROM feedback WHERE app_id = ? AND user_key IN (${marks}) ORDER BY created_at`,
          appId,
          ...keys,
        ),
        surveyResponses: rows(
          `SELECT id, survey_id, kind, answers, ts, session_id, platform, app_version
           FROM survey_responses WHERE app_id = ? AND user_key IN (${marks}) ORDER BY ts`,
          appId,
          ...keys,
        ),
        purchases: rows(
          `SELECT id, type, app_user_id, original_app_user_id, product_id, period_type, store, environment, price_usd,
             price_local, currency, ts, purchased_at, expiration_at, transaction_id, original_transaction_id, country
           FROM revenue_events WHERE app_id = ? AND (user_key IN (${marks}) OR app_user_id = ? OR original_app_user_id = ?) ORDER BY ts`,
          appId,
          ...keys,
          userId,
          userId,
        ),
      };
    });

  return { settings, save, scrubberFor, sweepApp, sweep, exportUser };
};

export type Privacy = ReturnType<typeof createPrivacy>;
