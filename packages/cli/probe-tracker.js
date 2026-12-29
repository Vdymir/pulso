// Decides, from one look after another, when Pulso went down, when it came back and what each destination must hear.
// It has no clock, network or files: `now` comes from outside, and what must survive a restart is in the state.
import { randomUUID } from "node:crypto";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A fall this soon after a recovery makes the next recovery wait for as long without failures. */
export const FLAP_MS = 30 * MINUTE;
/** When an outage that goes on is told again. No more after the last one. */
export const REMINDERS_MS = [HOUR, 6 * HOUR, 24 * HOUR];
/** Waits after each failed attempt to send a message. The last one repeats. */
const RETRIES_MS = [30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE];
const MAX_WAIT_MS = HOUR;
/** A recovery that could not be told in this time is not news any more. */
const RECOVERY_MS = 24 * HOUR;
/** Outages that wait for Pulso to take them. */
export const MAX_REPORTS = 20;

export const emptyState = (endpoint) => ({
  version: 1,
  endpoint,
  outage: null,
  lastEndedAt: null,
  recoveries: [],
  reports: [],
  lastReportAt: null,
});

export const createTracker = (state, { failures, recoveries, maxGapMs }) => {
  const none = () => ({ count: 0, firstAt: 0 });
  let streaks = { down: none(), stalled: none() };
  let goods = 0;
  let lastAt = null;

  /** It failed again after answering for a while: that while was not an outage. */
  const interrupt = (at) => {
    goods = 0;
    const { outage } = state;
    if (outage?.okSince == null) return;
    outage.upMs += Math.max(at - outage.okSince, 0);
    outage.okSince = null;
  };

  const end = (at, told) => {
    const { outage } = state;
    const endedAt = Math.max(at, outage.lastFailureAt);
    const { id, kind, reason, startedAt, lastFailureAt, upMs } = outage;
    state.reports = [...state.reports, { id, kind, reason, startedAt, lastFailureAt, endedAt, upMs }].slice(-MAX_REPORTS);
    if (told) {
      // Who did not hear that it was down does not hear that it is back.
      for (const [destination, notice] of Object.entries(outage.notices))
        if (notice.heard) state.recoveries.push({ destination, id, kind, reason, startedAt, endedAt, attempts: 0, nextAt: 0 });
    }
    state.lastEndedAt = endedAt;
    state.outage = null;
    goods = 0;
  };

  const begin = (kind, { reason, status }, at) => {
    const startedAt = streaks[kind].firstAt;
    const again = state.lastEndedAt !== null && startedAt - state.lastEndedAt < FLAP_MS;
    // It got worse, which is not a recovery.
    if (state.outage) end(startedAt, false);
    state.outage = {
      id: randomUUID(),
      kind,
      reason,
      status,
      startedAt,
      lastFailureAt: at,
      okSince: null,
      upMs: 0,
      again,
      notices: {},
    };
    // It is down again: nobody needs to hear now that it had come back.
    state.recoveries = [];
    streaks = { down: none(), stalled: none() };
  };

  const fail = (kind, check, at) => {
    if (state.outage?.kind === kind) {
      interrupt(at);
      Object.assign(state.outage, { reason: check.reason, status: check.status, lastFailureAt: at });
      return;
    }
    const streak = streaks[kind];
    if (streak.count === 0) streak.firstAt = at;
    streak.count += 1;
    if (streak.count >= failures) begin(kind, check, at);
  };

  const succeed = (at) => {
    const { outage } = state;
    outage.okSince ??= at;
    goods += 1;
    if (goods >= recoveries && (!outage.again || at - outage.okSince >= FLAP_MS)) end(outage.okSince, true);
  };

  /** Takes what one look said. A look without network says nothing: neither a failure nor a recovery. */
  const observe = (check, now) => {
    // Looks that are too far apart, or a clock that went back, do not make a row.
    if (lastAt !== null && (now < lastAt || now - lastAt > maxGapMs)) {
      streaks = { down: none(), stalled: none() };
      goods = 0;
    }
    lastAt = now;
    if (check.type === "unknown") return;
    if (check.type === "down") {
      streaks.stalled = none();
      // Failing again, also while a lesser problem was about to end.
      interrupt(now);
      fail("down", check, now);
      return;
    }
    streaks.down = none();
    if (check.type === "ok") streaks.stalled = none();
    // An answer of Pulso ends an outage, even if its work in the background is what fails now.
    if (state.outage && (check.type === "ok" || state.outage.kind === "down")) succeed(now);
    if (check.type === "stalled") fail("stalled", check, now);
  };

  /** Whether the next look should come soon, because something is about to be confirmed. */
  const isConfirming = () =>
    streaks.down.count > 0 || streaks.stalled.count > 0 || (state.outage !== null && goods > 0 && goods < recoveries);

  return { observe, isConfirming };
};

const noticeOf = (outage, id) => outage.notices[id] ?? { heard: false, reminders: 0, attempts: 0, nextAt: 0 };

/** The messages that must go out now. A pause holds all of them, and they are decided again when it ends. */
export const dueMessages = (state, destinations, now) => {
  const { outage } = state;
  const due = [];
  // While it answers but is not confirmed, saying that it is down would be late.
  if (outage && outage.okSince === null) {
    const { id: outageId, kind, reason, status, startedAt, again } = outage;
    const facts = { outageKind: kind, reason, status, startedAt, endedAt: null, again };
    for (const { id: destination } of destinations) {
      const notice = noticeOf(outage, destination);
      if (now < notice.nextAt) continue;
      const passed = REMINDERS_MS.filter((ms) => now - startedAt >= ms).length;
      if (!notice.heard) due.push({ id: `${outageId}-down`, destination, kind: "pulso_down", facts });
      else if (passed > notice.reminders)
        due.push({ id: `${outageId}-still-${passed}`, destination, kind: "pulso_still_down", facts });
    }
  }
  for (const r of state.recoveries)
    if (now >= r.nextAt && destinations.some((d) => d.id === r.destination))
      due.push({
        id: `${r.id}-recovered`,
        destination: r.destination,
        kind: "pulso_recovered",
        facts: { outageKind: r.kind, reason: r.reason, status: null, startedAt: r.startedAt, endedAt: r.endedAt, again: false },
      });
  return due;
};

const waitAfter = (attempts, asked) =>
  Math.max(RETRIES_MS[Math.min(attempts, RETRIES_MS.length) - 1], Math.min(asked ?? 0, MAX_WAIT_MS));

/** Writes down whether a message arrived. `wait` is what the destination asked for, in milliseconds. */
export const settleMessage = (state, message, { ok, wait }, now) => {
  if (message.kind === "pulso_recovered") {
    const recovery = state.recoveries.find((r) => r.destination === message.destination && message.id.startsWith(r.id));
    if (!recovery) return;
    recovery.attempts += 1;
    recovery.nextAt = now + waitAfter(recovery.attempts, wait);
    if (ok || now - recovery.endedAt > RECOVERY_MS) state.recoveries = state.recoveries.filter((r) => r !== recovery);
    return;
  }
  const { outage } = state;
  if (!outage || !message.id.startsWith(outage.id)) return;
  const notice = noticeOf(outage, message.destination);
  const attempts = ok ? 0 : notice.attempts + 1;
  outage.notices[message.destination] = {
    heard: notice.heard || ok,
    // The first message counts as the reminders of the time that already passed.
    reminders: ok ? REMINDERS_MS.filter((ms) => now - outage.startedAt >= ms).length : notice.reminders,
    attempts,
    nextAt: ok ? 0 : now + waitAfter(attempts, wait),
  };
};
