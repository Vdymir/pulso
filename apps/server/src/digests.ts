// Scheduled digests: a daily or weekly summary of an app's main numbers, sent to the alert destinations.
//
// A digest is due at an hour of the day in its time zone and covers the last complete day (or 7 complete days)
// there, compared with the same number of days before. The next due time is stored, so a restart neither loses
// nor repeats a digest: the outbox's dedup key holds one delivery per digest, destination and period.
import { DateTime, Option } from "effect";
import { z } from "zod";
import { type Alerts, cut, type DigestFacts, type DigestNumber } from "./alerts.ts";
import { type DB, parse, tx } from "./db.ts";
import type { createMetrics } from "./metrics.ts";
import { modulesOf } from "./modules.ts";
import { scrubText } from "./privacy.ts";
import { DAY, nowMillis, shortId } from "./util.ts";

export const MAX_DIGESTS_PER_APP = 10;
/** A digest the server could not send on time is still sent when it is less than this late. */
export const DIGEST_GRACE_MS = DAY;
const TOP_ISSUES = 3;
const TOP_EVENTS = 5;

/** The canonical name of an IANA time zone, or null. Fixed offsets such as "+02:00" are not accepted. */
export const canonicalTimeZone = (id: string): string | null => {
  if (/^[+-]/.test(id)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: id }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
};

export const digestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    destinations: z
      .array(z.string().max(40))
      .min(1)
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length, "duplicate destination"),
    enabled: z.boolean().default(true),
    frequency: z.enum(["daily", "weekly"]),
    /** ISO weekday of a weekly digest: 1 is Monday, 7 is Sunday. */
    weekday: z.int().min(1).max(7).optional(),
    hour: z.int().min(0).max(23),
    timeZone: z
      .string()
      .max(64)
      .default("UTC")
      .transform((id, ctx) => {
        const zone = canonicalTimeZone(id);
        if (zone === null) ctx.addIssue({ code: "custom", message: "unknown time zone" });
        return zone ?? "UTC";
      }),
  })
  .superRefine((d, ctx) => {
    if ((d.frequency === "weekly") !== (d.weekday !== undefined))
      ctx.addIssue({ code: "custom", path: ["weekday"], message: "required for weekly digests only" });
  });
export type DigestInput = z.infer<typeof digestSchema>;

// ───────── Calendar ─────────
// Days are numbered from 1970-01-01, so date arithmetic never depends on how long a day is in a time zone.

const zoneOf = (timeZone: string) => Option.getOrElse(DateTime.zoneFromString(timeZone), () => DateTime.zoneMakeOffset(0));

/** The calendar day of an instant in a time zone. */
export const localDay = (timeZone: string, at: number) => {
  const p = DateTime.toParts(DateTime.makeZonedUnsafe(at, { timeZone: zoneOf(timeZone) }));
  return Date.UTC(p.year, p.month - 1, p.day) / DAY;
};

/**
 * The instant of `hour`:00 on a day. An hour the clocks skip is moved forward by the gap, and an hour that
 * happens twice means the first one, so every day has exactly one.
 */
export const localInstant = (timeZone: string, day: number, hour: number) => {
  const p = DateTime.toPartsUtc(DateTime.makeUnsafe(day * DAY));
  return DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(
      { year: p.year, month: p.month, day: p.day, hour },
      { timeZone: zoneOf(timeZone), adjustForTimeZone: true, disambiguation: "compatible" },
    ),
  );
};

export const isoDate = (day: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(day * DAY));
/** 1970-01-01 was a Thursday. */
const isoWeekday = (day: number) => ((day + 3) % 7) + 1;

export interface Schedule {
  frequency: "daily" | "weekly";
  weekday: number | null;
  hour: number;
  timeZone: string;
}

/** The due times of a schedule around `at`, walking one day at a time in `step` direction. */
const occurrence = (s: Schedule, at: number, step: 1 | -1, matches: (instant: number) => boolean) => {
  let day = localDay(s.timeZone, at) - 2 * step;
  for (let i = 0; i < 20; i++, day += step) {
    if (s.frequency === "weekly" && isoWeekday(day) !== s.weekday) continue;
    const instant = localInstant(s.timeZone, day, s.hour);
    if (matches(instant)) return { at: instant, day };
  }
  throw new Error("No occurrence within 20 days");
};
/** The first time a schedule is due after `at`. */
export const nextOccurrence = (s: Schedule, at: number) => occurrence(s, at, 1, (instant) => instant > at);
/** The latest time a schedule was due, at or before `at`. */
export const lastOccurrence = (s: Schedule, at: number) => occurrence(s, at, -1, (instant) => instant <= at);

/** The complete days before `day` a digest covers, and the same number before those. Bounds are inclusive. */
export const periodBefore = (s: Schedule, day: number) => {
  const length = s.frequency === "weekly" ? 7 : 1;
  const bounds = (first: number) => ({
    first,
    last: first + length - 1,
    from: localInstant(s.timeZone, first, 0),
    to: localInstant(s.timeZone, first + length, 0) - 1,
  });
  return { days: length, current: bounds(day - length), previous: bounds(day - 2 * length) };
};

// ───────── Digests ─────────

type DigestRow = {
  id: string;
  app_id: string;
  name: string;
  destinations: string;
  frequency: "daily" | "weekly";
  weekday: number | null;
  hour: number;
  time_zone: string;
  enabled: number;
  next_run_at: number;
  created_at: number;
  updated_at: number;
};

const scheduleOf = (r: DigestRow): Schedule => ({
  frequency: r.frequency,
  weekday: r.weekday,
  hour: r.hour,
  timeZone: r.time_zone,
});
const digestOf = (r: DigestRow) => ({
  id: r.id,
  name: r.name,
  destinations: parse<string[]>(r.destinations) ?? [],
  enabled: r.enabled === 1,
  frequency: r.frequency,
  ...(r.weekday === null ? {} : { weekday: r.weekday }),
  hour: r.hour,
  timeZone: r.time_zone,
  nextRunAt: r.enabled === 1 ? r.next_run_at : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export type Digest = ReturnType<typeof digestOf>;

const round = (n: number, digits: number) => Number(n.toFixed(digits));

/** A count or an amount next to its previous one. There is no percentage of nothing. */
const compare = (value: number | null, previous: number | null): DigestNumber => ({
  value,
  previous,
  change: value === null || previous === null || previous <= 0 ? null : round(((value - previous) / previous) * 100, 1),
});

export interface DigestsOptions {
  alerts: Pick<Alerts, "enqueueDigest" | "testLimited">;
  metrics: Pick<ReturnType<typeof createMetrics>, "sessionSummary" | "topEvents" | "eventCount" | "newIssues" | "netRevenue">;
  now?: () => number;
}

export const createDigests = (db: DB, { alerts, metrics, now = nowMillis }: DigestsOptions) => {
  const q = {
    list: db.prepare("SELECT * FROM alert_digests WHERE app_id = ? ORDER BY created_at, rowid"),
    one: db.prepare("SELECT * FROM alert_digests WHERE app_id = ? AND id = ?"),
    count: db.prepare("SELECT COUNT(*) n FROM alert_digests WHERE app_id = ?"),
    due: db.prepare("SELECT * FROM alert_digests WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at LIMIT 1"),
    reschedule: db.prepare("UPDATE alert_digests SET next_run_at = ? WHERE id = ?"),
    app: db.prepare("SELECT created_at, modules FROM apps WHERE id = ?"),
    errorDays: db.prepare("SELECT errors_days FROM app_privacy WHERE app_id = ?"),
    firstSession: db.prepare("SELECT MIN(started_at) v FROM sessions WHERE app_id = ?"),
    firstEvent: db.prepare("SELECT MIN(ts) v FROM events WHERE app_id = ?"),
    firstError: db.prepare("SELECT MIN(ts) v FROM errors WHERE app_id = ?"),
    firstRevenue: db.prepare(
      "SELECT MIN(ts) v FROM revenue_events WHERE app_id = ? AND (environment IS NULL OR environment = 'PRODUCTION')",
    ),
  };

  /** Computes what a digest says about the complete days before `day`. Only reads, on time-bounded indexes. */
  const factsFor = (row: DigestRow, day: number, test: boolean): DigestFacts => {
    const appId = row.app_id;
    const { days, current, previous } = periodBefore(scheduleOf(row), day);
    const first = (statement: typeof q.firstEvent) => (statement.get(appId) as { v: number | null }).v ?? Infinity;
    const firstSession = first(q.firstSession);
    const firstEvent = first(q.firstEvent);
    const firstData = Math.min(firstSession, firstEvent, first(q.firstError));
    const firstRevenue = first(q.firstRevenue);
    const app = q.app.get(appId) as { created_at: number; modules: string | null };
    const createdAt = app.created_at;
    // Only what the app uses. Figures of a hidden module are left out, never sent as zero.
    const modules = modulesOf(app);
    const analytics = modules.includes("analytics");
    const errors = modules.includes("errors");
    /**
     * A period can be read when there was data by its end. It can be compared with only when the app existed and
     * was sending data for the whole of it, so a new app never reads as infinite growth.
     */
    const read = <T>(since: number, value: () => T) => (since <= current.to ? value() : null);
    const before = <T>(since: number, value: () => T) => (createdAt <= previous.from && since <= previous.from ? value() : null);

    const sessionsNow = read(firstSession, () => metrics.sessionSummary(appId, current.from, current.to));
    const sessionsThen = before(firstSession, () => metrics.sessionSummary(appId, previous.from, previous.to));
    const percent = (rate: number | null | undefined) => (rate === null || rate === undefined ? null : round(rate * 100, 2));
    const crashNow = percent(sessionsNow?.crashFreeSessions);
    const crashThen = percent(sessionsThen?.crashFreeSessions);

    // Errors kept for less than both periods would make the previous one look quieter than it was.
    const errorDays = (q.errorDays.get(appId) as { errors_days: number | null } | undefined)?.errors_days ?? null;
    const issuesNow = !errors ? null : read(firstData, () => metrics.newIssues(appId, current.from, current.to, TOP_ISSUES));
    const issuesThen =
      !errors || (errorDays !== null && errorDays <= 2 * days)
        ? null
        : before(firstData, () => metrics.newIssues(appId, previous.from, previous.to, 1).total);

    const events = !analytics
      ? null
      : read(firstEvent, () => metrics.topEvents(appId, { from: current.from, to: current.to, days }, "track", TOP_EVENTS, true));
    return {
      digestId: row.id,
      frequency: row.frequency,
      timeZone: row.time_zone,
      from: isoDate(current.first),
      to: isoDate(current.last),
      test,
      ...(analytics
        ? {
            activeUsers: compare(sessionsNow?.activeUsers ?? null, sessionsThen?.activeUsers ?? null),
            sessions: compare(sessionsNow?.sessions ?? null, sessionsThen?.sessions ?? null),
          }
        : {}),
      // Errors alone send no sessions unless the app asks for them, so there may be no rate to talk about.
      ...(errors && (analytics || crashNow !== null)
        ? {
            crashFreeSessions: {
              value: crashNow,
              previous: crashThen,
              change: crashNow === null || crashThen === null ? null : round(crashNow - crashThen, 2),
            },
          }
        : {}),
      ...(errors ? { newIssues: compare(issuesNow?.total ?? null, issuesThen) } : {}),
      ...(modules.includes("revenue") && firstRevenue <= current.to
        ? {
            netRevenue: compare(
              metrics.netRevenue(appId, current.from, current.to),
              before(firstRevenue, () => metrics.netRevenue(appId, previous.from, previous.to)),
            ),
          }
        : {}),
      // Titles and names are cut and scrubbed like the text of issue alerts.
      topIssues: (issuesNow?.top ?? []).map((i) => ({
        type: cut(i.type, 120),
        title: cut(scrubText(i.message), 120),
        users: i.users,
      })),
      topEvents: (events ?? []).map((e) => {
        const name = String(e.name);
        return {
          name: cut(scrubText(name), 80),
          ...compare(
            Number(e.count),
            before(firstEvent, () => metrics.eventCount(appId, name, previous.from, previous.to)),
          ),
        };
      }),
    };
  };

  const list = (appId: string) => (q.list.all(appId) as DigestRow[]).map(digestOf);
  const get = (appId: string, id: string) => {
    const row = q.one.get(appId, id) as DigestRow | undefined;
    return row ? digestOf(row) : null;
  };
  const full = (appId: string) => Number((q.count.get(appId) as { n: number }).n) >= MAX_DIGESTS_PER_APP;

  /** Creates or replaces a digest. It is next due after now, so saving never sends a past one. */
  const save = (appId: string, input: DigestInput, id: string = shortId()) => {
    const at = now();
    const schedule: Schedule = {
      frequency: input.frequency,
      weekday: input.weekday ?? null,
      hour: input.hour,
      timeZone: input.timeZone,
    };
    db.prepare(
      `INSERT INTO alert_digests (id, app_id, name, destinations, frequency, weekday, hour, time_zone, enabled,
         next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, destinations = excluded.destinations,
         frequency = excluded.frequency, weekday = excluded.weekday, hour = excluded.hour,
         time_zone = excluded.time_zone, enabled = excluded.enabled, next_run_at = excluded.next_run_at,
         updated_at = excluded.updated_at`,
    ).run(
      id,
      appId,
      input.name,
      JSON.stringify(input.destinations),
      schedule.frequency,
      schedule.weekday,
      schedule.hour,
      schedule.timeZone,
      input.enabled ? 1 : 0,
      nextOccurrence(schedule, at).at,
      at,
      at,
    );
    return get(appId, id) as Digest;
  };

  const remove = (appId: string, id: string) =>
    Number(db.prepare("DELETE FROM alert_digests WHERE app_id = ? AND id = ?").run(appId, id).changes) > 0;

  /**
   * Queues at most one due digest, so a backlog never holds the server for long. When several times were missed
   * only the latest counts, and only if it is less than DIGEST_GRACE_MS late. Returns what it did.
   */
  const tick = (): "queued" | "skipped" | null => {
    const at = now();
    const row = q.due.get(at) as DigestRow | undefined;
    if (!row) return null;
    const schedule = scheduleOf(row);
    const next = nextOccurrence(schedule, at).at;
    try {
      const due = lastOccurrence(schedule, at);
      if (due.at < row.next_run_at || at - due.at >= DIGEST_GRACE_MS) {
        q.reschedule.run(next, row.id);
        return "skipped";
      }
      const facts = factsFor(row, due.day, false);
      tx(db, () => {
        alerts.enqueueDigest(
          row.app_id,
          row.id,
          parse<string[]>(row.destinations) ?? [],
          `digest:${row.id}:${facts.from}:${facts.to}`,
          facts,
        );
        q.reschedule.run(next, row.id);
      });
      return "queued";
    } catch (error) {
      // A digest that cannot be computed must not stop the others from being sent.
      q.reschedule.run(next, row.id);
      throw error;
    }
  };

  /**
   * Queues the digest for the latest complete period, marked as a test. Returns null, queuing nothing, when one
   * of its destinations already got too many tests.
   */
  const sendNow = (appId: string, id: string) => {
    const row = q.one.get(appId, id) as DigestRow | undefined;
    if (!row) return null;
    const destinations = parse<string[]>(row.destinations) ?? [];
    if (destinations.some(alerts.testLimited)) return null;
    const facts = factsFor(row, localDay(row.time_zone, now()), true);
    tx(db, () => alerts.enqueueDigest(appId, id, destinations, `test:${shortId()}`, facts));
    return facts;
  };

  return { list, get, full, save, remove, tick, sendNow };
};

export type Digests = ReturnType<typeof createDigests>;
