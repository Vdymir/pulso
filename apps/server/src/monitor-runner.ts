// Decides when each monitor is checked, and runs the checks. Only the server starts it (index.ts): query workers build
// the same services, but never call it.
import { Effect, FiberSet } from "effect";
import type { DB } from "./db.ts";
import { check, type CheckDeps } from "./monitor-check.ts";
import type { CheckedCertificate } from "./monitor-certificates.ts";
import { type CheckResult, MONITOR_LIMITS as LIMITS } from "./monitor-schemas.ts";
import { type MonitorRow, type Monitors, settingsOf } from "./monitors.ts";
import { shortId } from "./util.ts";

/** A longer pause between two looks at the clock means that the machine slept or the clock changed. */
const GAP_MS = 30_000;
/** After a restart or a sleep, what was due is spread over this long at most. */
const SPREAD_MS = 60_000;
/** What a check may take beyond its timeout before its result says more about this machine than about the service. */
const GRACE_MS = 5_000;
const MINUTE = 60_000;

export type Refusal = "off" | "paused" | "recent" | "busy";

export interface RunnerOptions extends Omit<CheckDeps, "onRequest" | "onCertificate" | "mayInspect"> {
  readonly monitors: Monitors;
  /** From 0 to 1, for the jitter. Injected by tests. */
  readonly random?: () => number;
  /** Called after each look at what is due. */
  readonly onLook?: () => void;
}

export const createMonitorRunner = (db: DB, { monitors, random = Math.random, onLook, ...deps }: RunnerOptions) => {
  const { now } = deps;
  /** The app of each check that runs now, by claim. */
  const running = new Map<string, string>();
  /** When the requests and the manual checks of the last minute were made. */
  let requests: number[] = [];
  const manual = new Map<string, number[]>();
  let lastLook: number | null = null;
  const lastMinute = (times: number[]) => times.filter((at) => at <= now() && at > now() - MINUTE);

  const q = {
    due: db.prepare(
      `SELECT id, app_id FROM monitors WHERE paused = 0 AND next_check_at <= ?1 AND (claimed_until IS NULL OR claimed_until <= ?1)
       ORDER BY next_check_at LIMIT 500`,
    ),
    // One statement, so if two processes share the database only one of them gets each check.
    claim: db.prepare(
      `UPDATE monitors SET claim = ?2, claimed_until = ?3 + ?4, started_at = ?3, next_check_at = ?3 + CAST(interval_seconds * ?5 AS INTEGER)
       WHERE id = ?1 AND paused = 0 AND (claimed_until IS NULL OR claimed_until <= ?3) AND next_check_at <= ?6 RETURNING *`,
    ),
    release: db.prepare("UPDATE monitors SET claim = NULL, claimed_until = NULL WHERE id = ? AND claim = ?"),
    late: db.prepare(
      "SELECT id, interval_seconds FROM monitors WHERE paused = 0 AND (next_check_at <= ?1 OR next_check_at > ?1 + interval_seconds * 1100)",
    ),
    move: db.prepare("UPDATE monitors SET next_check_at = ? WHERE id = ?"),
  };

  const hasRoom = (appId: string) =>
    running.size < LIMITS.concurrentChecks &&
    requests.length < LIMITS.requestsPerMinute &&
    [...running.values()].filter((app) => app === appId).length < LIMITS.concurrentChecksPerApp;

  /** Takes a check for this process. `dueBefore` is infinite for the checks that somebody asks for. */
  const take = (id: string, appId: string, dueBefore: number) => {
    const claim = shortId();
    // Up to 5% sooner or later each time, so that monitors created together drift apart.
    const jitter = 1000 * (0.95 + random() * 0.1);
    const row = q.claim.get(id, claim, now(), LIMITS.maxTimeoutMs + 3 * GRACE_MS, jitter, dueBefore) as MonitorRow | undefined;
    if (!row) return null;
    running.set(claim, appId);
    return run(row, claim);
  };

  /** Checks one monitor and keeps the result. Null when it does not count. */
  const run = (row: MonitorRow, claim: string): Effect.Effect<CheckResult | null> => {
    const settings = settingsOf(row);
    const startedAt = now();
    let certificate: CheckedCertificate | null = null;
    return check(settings, {
      ...deps,
      onRequest: () => requests.push(now()),
      onCertificate: (seen) => {
        certificate = seen;
      },
      mayInspect: (problem) => monitors.mayInspect(row.id, problem),
    }).pipe(
      Effect.catchDefect((defect) =>
        Effect.as(Effect.logError(`Monitor ${row.id} failed`, defect), {
          at: now(),
          outcome: "inconclusive",
          reason: "internal",
          status: null,
          durationMs: null,
        } satisfies CheckResult),
      ),
      Effect.map((result) => {
        const took = now() - startedAt;
        // The machine slept, or its clock moved, in the middle.
        if (took < 0 || took > settings.timeoutMs + GRACE_MS) return null;
        return monitors.record(row, claim, result, certificate) ? result : null;
      }),
      // The database did not take the result. The next check gets another chance.
      Effect.catchDefect((defect) => Effect.as(Effect.logError(`Monitor ${row.id} was not saved`, defect), null)),
      Effect.ensuring(
        Effect.sync(() => {
          running.delete(claim);
          q.release.run(row.id, claim);
        }),
      ),
    );
  };

  /**
   * The checks that must start now, already taken. Each monitor that is late is checked once, however many checks it
   * missed, and what a restart or a sleep left late does not all start together.
   */
  const due = (): Effect.Effect<CheckResult | null>[] => {
    if (!monitors.enabled) return [];
    const at = now();
    if (lastLook === null || at < lastLook || at - lastLook > GAP_MS)
      for (const row of q.late.all(at) as { id: string; interval_seconds: number }[])
        q.move.run(Math.round(at + random() * Math.min(SPREAD_MS, row.interval_seconds * 1000)), row.id);
    lastLook = at;
    requests = lastMinute(requests);
    const taken: Effect.Effect<CheckResult | null>[] = [];
    for (const { id, app_id } of q.due.all(at) as { id: string; app_id: string }[]) {
      if (running.size >= LIMITS.concurrentChecks) break;
      // Counted before they are made, so that many checks that start together stay within the limit.
      if (requests.length + taken.length >= LIMITS.requestsPerMinute) break;
      const started = hasRoom(app_id) ? take(id, app_id, at) : null;
      if (started) taken.push(started);
    }
    return taken;
  };

  /** Runs what is due and waits for it. */
  const tick = Effect.suspend(() => Effect.all(due(), { concurrency: "unbounded" }));

  /** Looks once per second, until it is interrupted. That also stops the checks that are running. */
  const start = Effect.scoped(
    Effect.gen(function* () {
      const fibers = yield* FiberSet.make();
      return yield* Effect.suspend(() => Effect.forEach(due(), (one) => FiberSet.run(fibers, one))).pipe(
        Effect.andThen(Effect.sync(() => onLook?.())),
        Effect.catchCause((cause) => Effect.logError("Monitors failed", cause)),
        Effect.andThen(Effect.sleep("1 second")),
        Effect.forever,
      );
    }),
  );

  /** A check that somebody asks for. It counts like the others, and moves the next one. */
  const checkNow = (row: MonitorRow): Effect.Effect<CheckResult | null> | Refusal => {
    if (!monitors.enabled) return "off";
    if (row.paused === 1) return "paused";
    const at = now();
    if (row.started_at !== null && at >= row.started_at && at - row.started_at < LIMITS.minGapSeconds * 1000) return "recent";
    requests = lastMinute(requests);
    for (const [app, times] of manual) if (lastMinute(times).length === 0) manual.delete(app);
    const asked = lastMinute(manual.get(row.app_id) ?? []);
    if (asked.length >= LIMITS.manualChecksPerMinute || !hasRoom(row.app_id)) return "busy";
    const started = take(row.id, row.app_id, Number.MAX_SAFE_INTEGER);
    if (!started) return "recent";
    manual.set(row.app_id, [...asked, at]);
    return started;
  };

  return { start, tick, checkNow };
};
export type MonitorRunner = ReturnType<typeof createMonitorRunner>;
