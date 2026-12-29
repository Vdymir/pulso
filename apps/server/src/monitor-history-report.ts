// What the history of a monitor says about a period, without mixing two targets and with the time that nobody observed.
import { type DB, parse } from "./db.ts";
import {
  type BucketHours,
  bucketStart,
  COLUMN,
  type HistoryRow,
  HOUR,
  type MonitorHistory,
  openStretch,
  piecesOf,
  type Reasons,
} from "./monitor-history.ts";
import { HISTORY_LIMITS as LIMITS, type MonitorChange, type MonitorHistoryView } from "./monitor-history-schemas.ts";
import { type Latencies, latencyPercentile, mergeLatencies, noLatencies, unpackLatencies } from "./monitor-latency.ts";
import { type CheckReason, isInconclusive } from "./monitor-reasons.ts";

/** A period with its limits, `to` not included. */
interface Span {
  readonly from: number;
  readonly to: number;
}
const overlap = (a: Span, b: Span) => Math.max(Math.min(a.to, b.to) - Math.max(a.from, b.from), 0);

/** What a bucket or a whole period adds up to. */
interface Sum {
  up_ms: number;
  down_ms: number;
  inconclusive_ms: number;
  ok: number;
  reasons: Reasons;
  latencies: Latencies;
}
const nothing = (): Sum => ({ up_ms: 0, down_ms: 0, inconclusive_ms: 0, ok: 0, reasons: {}, latencies: noLatencies() });
const addTo = (sum: Sum, more: Sum) => {
  for (const column of ["up_ms", "down_ms", "inconclusive_ms", "ok"] as const) sum[column] += more[column];
  for (const [reason, n] of Object.entries(more.reasons) as [CheckReason, number][])
    sum.reasons[reason] = (sum.reasons[reason] ?? 0) + n;
  mergeLatencies(sum.latencies, more.latencies);
};
/** After a clock was set back, an hour that is not over may already be full. It cannot tell more time than it has. */
const fit = (sum: Sum, span: Span) => {
  const known = sum.up_ms + sum.down_ms + sum.inconclusive_ms;
  const length = span.to - span.from;
  if (known <= length) return;
  for (const column of ["up_ms", "down_ms", "inconclusive_ms"] as const) sum[column] = Math.floor((sum[column] / known) * length);
};
const measured = (sum: Sum, span: Span, paused: readonly Span[]) => {
  const byReason = Object.entries(sum.reasons) as [CheckReason, number][];
  const count = (inconclusive: boolean) =>
    byReason.reduce((total, [reason, n]) => total + (isInconclusive(reason) === inconclusive ? n : 0), 0);
  const left = Math.max(span.to - span.from - sum.up_ms - sum.down_ms - sum.inconclusive_ms, 0);
  const pausedMs = Math.min(
    paused.reduce((total, pause) => total + overlap(pause, span), 0),
    left,
  );
  return {
    upMs: sum.up_ms,
    downMs: sum.down_ms,
    inconclusiveMs: sum.inconclusive_ms,
    pausedMs,
    unobservedMs: left - pausedMs,
    checks: { ok: sum.ok, failed: count(false), inconclusive: count(true) },
    reasons: sum.reasons,
    p50: latencyPercentile(sum.latencies, 0.5),
    p95: latencyPercentile(sum.latencies, 0.95),
  };
};

/** The pauses, from the newest change to the oldest: what is known for sure is whether it is paused now. */
const pausesOf = (changes: readonly MonitorChange[], pausedNow: boolean, now: number): Span[] => {
  const pauses: Span[] = [];
  let end = pausedNow ? now : null;
  for (const { kind, at } of changes) {
    if (kind === "resumed") end = at;
    if (kind !== "paused") continue;
    if (end !== null) pauses.push({ from: at, to: end });
    end = null;
  }
  // The change that started it is too old to be kept.
  return end === null ? pauses : [...pauses, { from: 0, to: end }];
};

export const createHistoryReport = (db: DB, history: MonitorHistory) => {
  const changesOf = db.prepare("SELECT id, at, kind, details FROM monitor_changes WHERE monitor_id = ? ORDER BY id DESC");
  const rowsOf = db.prepare(
    "SELECT * FROM monitor_history WHERE monitor_id = ? AND hours = ? AND start >= ? AND start <= ? AND target = ?",
  );

  /** Null when the monitor never asked for that target in that period. */
  return (
    monitor: { id: string; paused: boolean },
    asked: { days: number; target: number | null },
    now: number,
  ): MonitorHistoryView | null => {
    const watch = history.watchOf(monitor.id);
    if (!watch) return null;
    const days = Math.min(Math.max(asked.days, 1), history.days);
    const hours: BucketHours = days <= LIMITS.hourlyDays ? 1 : 24;
    const size = hours * HOUR;
    const begins = bucketStart(now, hours) - ((days * 24) / hours - 1) * size;

    const changes = (changesOf.all(monitor.id) as { id: number; at: number; kind: string; details: string | null }[]).map(
      ({ details, ...row }) => ({ ...row, ...parse<object>(details) }) as MonitorChange,
    );
    // Newest first. Each target lasts until the next one began, and the first one since the history did.
    const targets: MonitorHistoryView["targets"] = [];
    let end = now;
    for (const change of changes) {
      if (change.kind !== "target") continue;
      targets.push({ target: change.target, from: Math.min(change.at, end), to: end });
      end = Math.min(change.at, end);
    }
    targets.push({ target: (targets.at(-1)?.target ?? watch.target + 1) - 1, from: Math.min(watch.since, end), to: end });
    const shown = targets
      .filter((t) => t.to > begins || t.target === watch.target)
      .map((t) => ({ ...t, from: Math.min(Math.max(t.from, begins), t.to) }))
      .slice(0, LIMITS.targets);
    const chosen = shown.find((t) => t.target === (asked.target ?? watch.target));
    if (!chosen) return null;

    const sums = new Map<number, Sum>();
    for (const row of rowsOf.all(monitor.id, hours, bucketStart(chosen.from, hours), chosen.to, chosen.target) as unknown[]) {
      const { start, reasons, latency, up_ms, down_ms, inconclusive_ms, ok } = row as HistoryRow;
      const latencies = unpackLatencies(latency);
      sums.set(start, { up_ms, down_ms, inconclusive_ms, ok, reasons: parse<Reasons>(reasons) ?? {}, latencies });
    }
    // The last check, which stands for the time since then, is only added when the next one arrives.
    const open = chosen.target === watch.target ? openStretch(watch, now) : null;
    for (const { start, ms } of open ? piecesOf(open, hours) : []) {
      if (start < begins) continue;
      const sum = sums.get(start) ?? nothing();
      sum[COLUMN[open!.outcome]] += ms;
      sums.set(start, sum);
    }

    const pauses = pausesOf(changes, monitor.paused, now);
    const total = nothing();
    const buckets: MonitorHistoryView["buckets"] = [];
    let start = bucketStart(chosen.from, hours);
    do {
      const sum = sums.get(start) ?? nothing();
      const span = { from: Math.max(start, chosen.from), to: Math.min(start + size, chosen.to) };
      fit(sum, span);
      addTo(total, sum);
      buckets.push({ start, ...measured(sum, span, pauses) });
      start += size;
      // The hour or day that begins right now is also there, with the check that was just made.
    } while (start < chosen.to || (start === now && chosen.to === now));

    const totals = measured(total, chosen, pauses);
    const known = totals.upMs + totals.downMs;
    const length = chosen.to - chosen.from;
    const coverage = length > 0 ? known / length : null;
    const availabilityMissing =
      totals.checks.ok + totals.checks.failed < LIMITS.minChecks
        ? "few_checks"
        : (coverage ?? 0) < LIMITS.minCoverage
          ? "low_coverage"
          : null;
    const recent = changes.filter((change) => change.at >= begins);
    return {
      monitorId: monitor.id,
      days,
      keptDays: history.days,
      from: chosen.from,
      to: chosen.to,
      bucketHours: hours,
      target: chosen.target,
      targets: shown,
      totals: {
        ...totals,
        availability: availabilityMissing === null ? totals.upMs / known : null,
        availabilityMissing,
        coverage,
      },
      buckets,
      changes: recent.slice(0, LIMITS.changes),
      omittedChanges: Math.max(recent.length - LIMITS.changes, 0),
    };
  };
};
