// What the results of a monitor say together.
import type { CheckResult, MonitorView } from "./monitor-schemas.ts";

export interface MonitorState {
  readonly state: "unknown" | "up" | "down";
  readonly since: number | null;
  readonly successes: number;
  readonly failures: number;
  /** The last result that said something about the service. */
  readonly conclusiveAt: number | null;
  /** The first of those results in a row. */
  readonly streakSince: number | null;
}
export const UNKNOWN: MonitorState = {
  state: "unknown",
  since: null,
  successes: 0,
  failures: 0,
  conclusiveAt: null,
  streakSince: null,
};

/** How long the last conclusive result stands: three intervals, and a minute for checks that wait their turn. */
export const staleAfterMs = (intervalSeconds: number) => (3 * intervalSeconds + 60) * 1000;
export const isStale = (s: Pick<MonitorState, "conclusiveAt">, intervalSeconds: number, at: number) =>
  s.conclusiveAt === null || at - s.conclusiveAt > staleAfterMs(intervalSeconds);

export interface StateRules {
  readonly intervalSeconds: number;
  readonly failAfter: number;
  readonly recoverAfter: number;
}

/** The state after one more result. */
export const nextState = (before: MonitorState, result: CheckResult, rules: StateRules): MonitorState => {
  if (result.outcome === "inconclusive") return before;
  // Results from before a long gap are not in a row with this one, and nobody knows what happened in between.
  const last = isStale(before, rules.intervalSeconds, result.at) ? UNKNOWN : before;
  const ok = result.outcome === "ok";
  const successes = ok ? last.successes + 1 : 0;
  const failures = ok ? 0 : last.failures + 1;
  const reached = ok ? successes >= rules.recoverAfter : failures >= rules.failAfter;
  const state = reached ? (ok ? "up" : "down") : last.state;
  const since = state === last.state ? last.since : result.at;
  const streakSince = successes + failures === 1 ? result.at : last.streakSince;
  return { state, since, successes, failures, conclusiveAt: result.at, streakSince };
};

/** What to show now, which also depends on how long ago the last result was. */
export const shownState = (
  s: MonitorState,
  { paused, enabled, last }: { paused: boolean; enabled: boolean; last: CheckResult | null },
  intervalSeconds: number,
  at: number,
): Pick<MonitorView, "state" | "unknownReason" | "since"> => {
  if (paused) return { state: "paused", unknownReason: null, since: null };
  const unknown = (unknownReason: MonitorView["unknownReason"]) => ({ state: "unknown" as const, unknownReason, since: null });
  if (!enabled) return unknown("monitoring_off");
  if (isStale(s, intervalSeconds, at)) {
    if (!last) return unknown("never_checked");
    const recent = at - last.at <= staleAfterMs(intervalSeconds);
    return unknown(recent && last.outcome === "inconclusive" ? (last.reason as MonitorView["unknownReason"]) : "stale");
  }
  return s.state === "unknown" ? unknown("confirming") : { state: s.state, unknownReason: null, since: s.since };
};
