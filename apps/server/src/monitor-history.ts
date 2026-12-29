// The history of each monitor: how long it was up and down, how long its answers took and why they failed, added up by
// hour and by day of UTC. monitors.ts calls the writing half in the same transaction as each result, so a check counts
// once or not at all. monitor-history-report.ts reads it.
import { Effect } from "effect";
import { type DB, parse } from "./db.ts";
import { HISTORY_LIMITS as LIMITS, type MonitorChange } from "./monitor-history-schemas.ts";
import { addLatency, packLatencies, unpackLatencies } from "./monitor-latency.ts";
import type { CheckReason } from "./monitor-reasons.ts";
import type { CheckResult } from "./monitor-schemas.ts";
import { DAY } from "./util.ts";

export const HOUR = 3_600_000;
export type BucketHours = 1 | 24;
/** Two more than the longest period told by hours, whatever the time of day. */
const HOURLY_DAYS_KEPT = LIMITS.hourlyDays + 2;

/** PULSO_MONITOR_HISTORY_DAYS: how long the server keeps the history of its monitors. */
export const parseHistoryDays = (text: string | undefined): number => {
  const value = text?.trim();
  if (!value) return LIMITS.days;
  const days = Number(value);
  if (!Number.isInteger(days) || days < LIMITS.minDays || days > LIMITS.maxDays)
    throw new Error(`PULSO_MONITOR_HISTORY_DAYS must be a whole number from ${LIMITS.minDays} to ${LIMITS.maxDays}`);
  return days;
};

/** The start of the hour or day of UTC that a moment is in. */
export const bucketStart = (at: number, hours: BucketHours) => at - (at % (hours * HOUR));

/**
 * How long a check stands for when no other follows: until the next one should have arrived, which is up to 5% later
 * than the interval, may take its whole timeout, and may wait a little for its turn. After that nobody knows.
 */
export const standsForMs = (m: { intervalSeconds: number; timeoutMs: number }) => m.intervalSeconds * 1_050 + m.timeoutMs + 5_000;

type Outcome = CheckResult["outcome"];
export interface Stretch {
  readonly from: number;
  readonly to: number;
  readonly outcome: Outcome;
}
export interface WatchRow {
  monitor_id: string;
  since: number;
  target: number;
  open_from: number | null;
  open_until: number | null;
  open_outcome: Outcome | null;
}
export interface HistoryRow {
  start: number;
  target: number;
  up_ms: number;
  down_ms: number;
  inconclusive_ms: number;
  ok: number;
  reasons: string | null;
  latency: Uint8Array | null;
}
export type Reasons = Partial<Record<CheckReason, number>>;
export const COLUMN = { ok: "up_ms", failed: "down_ms", inconclusive: "inconclusive_ms" } as const;

/** The time that the last check stands for until `at`, or null when there is none. */
export const openStretch = (watch: WatchRow, at: number): Stretch | null => {
  if (watch.open_from === null || watch.open_until === null || watch.open_outcome === null) return null;
  const to = Math.min(at, watch.open_until);
  return to > watch.open_from ? { from: watch.open_from, to, outcome: watch.open_outcome } : null;
};

/** Cuts a stretch at the limits of hours or days. */
export const piecesOf = ({ from, to }: Stretch, hours: BucketHours) => {
  const pieces: { start: number; ms: number }[] = [];
  for (let at = from; at < to;) {
    const start = bucketStart(at, hours);
    const end = Math.min(to, start + hours * HOUR);
    pieces.push({ start, ms: end - at });
    at = end;
  }
  return pieces;
};

type ChangeInput = MonitorChange extends infer C ? (C extends unknown ? Omit<C, "id" | "at"> : never) : never;

export const createMonitorHistory = (db: DB, days: number) => {
  const q = {
    watch: db.prepare("SELECT * FROM monitor_watch WHERE monitor_id = ?"),
    begin: db.prepare("INSERT INTO monitor_watch (monitor_id, since) VALUES (?, ?)"),
    open: db.prepare("UPDATE monitor_watch SET open_from = ?, open_until = ?, open_outcome = ? WHERE monitor_id = ?"),
    retarget: db.prepare("UPDATE monitor_watch SET target = target + 1 WHERE monitor_id = ? RETURNING target"),
    row: db.prepare("SELECT * FROM monitor_history WHERE monitor_id = ? AND hours = ? AND start = ? AND target = ?"),
    save: db.prepare(
      `INSERT OR REPLACE INTO monitor_history
         (monitor_id, hours, start, target, up_ms, down_ms, inconclusive_ms, ok, reasons, latency)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    change: db.prepare("INSERT INTO monitor_changes (monitor_id, at, kind, details) VALUES (?, ?, ?, ?)"),
    trim: db.prepare(
      `DELETE FROM monitor_changes WHERE monitor_id = ?1 AND kind = ?2 AND id <= (
         SELECT id FROM monitor_changes WHERE monitor_id = ?1 AND kind = ?2 ORDER BY id DESC LIMIT 1 OFFSET ?3)`,
    ),
  };
  const watchOf = (id: string) => q.watch.get(id) as WatchRow | undefined;

  /** Adds a stretch and a check to the hours and days that they touch. */
  const add = (id: string, target: number, stretch: Stretch | null, result: CheckResult | null) => {
    for (const hours of [1, 24] as const) {
      const pieces = new Map(stretch ? piecesOf(stretch, hours).map(({ start, ms }) => [start, ms]) : []);
      const checked = result && bucketStart(result.at, hours);
      if (checked !== null && !pieces.has(checked)) pieces.set(checked, 0);
      for (const [start, ms] of pieces) {
        const row = (q.row.get(id, hours, start, target) as HistoryRow | undefined) ?? {
          up_ms: 0,
          down_ms: 0,
          inconclusive_ms: 0,
          ok: 0,
          reasons: null,
          latency: null,
        };
        if (stretch) {
          // A clock that was set back goes through the same hour twice, which still has 60 minutes.
          const room = hours * HOUR - row.up_ms - row.down_ms - row.inconclusive_ms;
          row[COLUMN[stretch.outcome]] += Math.max(Math.min(ms, room), 0);
        }
        if (result && start === checked) {
          if (result.reason === null) row.ok++;
          else {
            const reasons = parse<Reasons>(row.reasons) ?? {};
            row.reasons = JSON.stringify({ ...reasons, [result.reason]: (reasons[result.reason] ?? 0) + 1 });
          }
          if (result.outcome === "ok" && result.durationMs !== null) {
            const latencies = unpackLatencies(row.latency);
            addLatency(latencies, result.durationMs);
            row.latency = packLatencies(latencies);
          }
        }
        q.save.run(id, hours, start, target, row.up_ms, row.down_ms, row.inconclusive_ms, row.ok, row.reasons, row.latency);
      }
    }
  };

  const change = (id: string, at: number, { kind, ...details }: ChangeInput) => {
    q.change.run(id, at, kind, Object.keys(details).length > 0 ? JSON.stringify(details) : null);
    q.trim.run(id, kind, LIMITS.changesPerKind);
  };

  /** Starts the history of a new monitor. */
  const begin = (id: string, at: number, paused: boolean) => {
    q.begin.run(id, at);
    if (paused) change(id, at, { kind: "paused" });
  };

  /** Adds a check, and the time that the one before it stands for. */
  const record = (id: string, result: CheckResult, settings: { intervalSeconds: number; timeoutMs: number }) => {
    const watch = watchOf(id);
    if (!watch) return;
    add(id, watch.target, openStretch(watch, result.at), result);
    q.open.run(result.at, result.at + standsForMs(settings), result.outcome, id);
  };

  /** The last check stands for nothing after `at`: the monitor was paused, or asks for something else. */
  const close = (id: string, at: number) => {
    const watch = watchOf(id);
    if (!watch) return;
    add(id, watch.target, openStretch(watch, at), null);
    q.open.run(null, null, null, id);
  };

  /** What is asked changed, so what follows is about another target. */
  const retarget = (id: string, at: number, fields: string[]) => {
    const next = q.retarget.get(id) as { target: number } | undefined;
    if (next) change(id, at, { kind: "target", target: next.target, fields });
  };

  /**
   * Starts the history of monitors from before there was one, with the results that they kept, which are all about what
   * they ask now. When a paused one stopped is not known, so its last check stands for no time.
   */
  const adopt = (at: number) => {
    const found = db
      .prepare(
        `SELECT id, paused, settings FROM monitors WHERE NOT EXISTS (SELECT 1 FROM monitor_watch WHERE monitor_id = monitors.id)`,
      )
      .all() as { id: string; paused: number; settings: string }[];
    const results = db.prepare(
      "SELECT at, outcome, reason, status, duration_ms durationMs FROM monitor_results WHERE monitor_id = ? ORDER BY id",
    );
    for (const { id, paused, settings } of found) {
      const kept = results.all(id) as unknown as CheckResult[];
      begin(id, Math.min(at, ...kept.map((r) => r.at)), false);
      for (const result of kept) record(id, result, parse<{ intervalSeconds: number; timeoutMs: number }>(settings)!);
      if (paused === 0) continue;
      q.open.run(null, null, null, id);
      change(id, at, { kind: "paused" });
    }
    return found.length;
  };

  /**
   * Deletes what is older than the server keeps, a monitor at a time so that other requests get their turn. A monitor
   * never has more than a few thousand rows, and once this runs every hour only a few are old.
   */
  const prune = Effect.fn("monitorHistory.prune")(function* (at: number) {
    const cutoff = bucketStart(at, 24) - days * DAY;
    const buckets = db.prepare("DELETE FROM monitor_history WHERE monitor_id = ? AND hours = ? AND start < ?");
    const changes = db.prepare("DELETE FROM monitor_changes WHERE monitor_id = ? AND at < ?");
    // Without this, keeping more days later would show as unobserved the ones that were deleted.
    const since = db.prepare("UPDATE monitor_watch SET since = ?1 WHERE monitor_id = ?2 AND since < ?1");
    let deleted = 0;
    for (const { monitor_id: id } of db.prepare("SELECT monitor_id FROM monitor_watch").all() as { monitor_id: string }[]) {
      deleted += Number(buckets.run(id, 1, bucketStart(at, 24) - HOURLY_DAYS_KEPT * DAY).changes);
      deleted += Number(buckets.run(id, 24, cutoff).changes);
      deleted += Number(changes.run(id, cutoff).changes);
      since.run(cutoff, id);
      yield* Effect.yieldNow;
    }
    return deleted;
  });

  return { days, watchOf, begin, record, close, retarget, change, adopt, prune };
};
export type MonitorHistory = ReturnType<typeof createMonitorHistory>;
