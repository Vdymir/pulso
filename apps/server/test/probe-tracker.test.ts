// When the probe says that Pulso is down or back, with a clock that the tests move.
import { describe, expect, it } from "bun:test";
import { DAY } from "../src/util.ts";
import { down, ok, stalled, tracker, unknown } from "./helpers/probe-cli.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** One second before midnight in UTC, so that every case crosses it. */
const START = Date.UTC(2026, 11, 31, 23, 59, 59);
const destinations = [{ id: "a" }, { id: "b" }];

const world = (options = {}) => {
  let now = START;
  const state = tracker.emptyState("https://example.invalid");
  const settings = { failures: 3, recoveries: 2, maxGapMs: 5 * MINUTE, ...options };
  let current = tracker.createTracker(state, settings);
  const sent: string[] = [];
  const failing = new Set<string>();
  const tell = () => {
    for (const m of tracker.dueMessages(state, destinations, now)) {
      const arrived = !failing.has(m.destination);
      if (arrived) sent.push(`${m.destination} ${m.kind} ${m.facts.outageKind}`);
      tracker.settleMessage(state, m, { ok: arrived }, now);
    }
  };
  /** Looks once per minute with each result, and tells what is due. Answers what arrived. */
  const see = (...checks: unknown[]) => {
    const before = sent.length;
    for (const check of checks) {
      now += MINUTE;
      current.observe(check, now);
      tell();
    }
    return sent.slice(before);
  };
  return {
    state,
    see,
    tell,
    failing,
    wait: (ms: number) => (now += ms),
    now: () => now,
    restart: () => (current = tracker.createTracker(state, settings)),
    isConfirming: () => current.isConfirming(),
  };
};
const times = <T>(n: number, x: T) => Array.from({ length: n }, () => x);
const both = (kind: string, outage = "down") => [`a ${kind} ${outage}`, `b ${kind} ${outage}`];

describe("an outage", () => {
  it("needs failures in a row, and begins with the first one", () => {
    const w = world();
    expect(w.see(down, down, ok, down, down)).toEqual([]);
    expect(w.isConfirming()).toBe(true);
    expect(w.see(down)).toEqual(both("pulso_down"));
    expect(w.state.outage.startedAt).toBe(START + 4 * MINUTE);
    expect(w.see(...times(10, down))).toEqual([]);
  });

  it("ends with successes in a row, at the first one, and is told once", () => {
    const w = world();
    w.see(down, down, down);
    expect(w.see(ok, down, ok)).toEqual([]);
    expect(w.see(ok)).toEqual(both("pulso_recovered"));
    expect(w.see(ok, ok)).toEqual([]);
    const [report] = w.state.reports;
    expect([report.startedAt, report.lastFailureAt, report.endedAt]).toEqual([1, 5, 6].map((n) => START + n * MINUTE));
    // It answered for a minute in between.
    expect(report.upMs).toBe(MINUTE);
  });

  it("is never made of looks without network, which do not end one either", () => {
    const w = world();
    expect(w.see(...times(20, unknown))).toEqual([]);
    expect(w.state.outage).toBeNull();
    w.see(down, down, unknown, down);
    expect(w.state.outage).not.toBeNull();
    w.see(ok, ...times(5, unknown));
    expect(w.state.outage).not.toBeNull();
  });

  it("does not join failures that are far apart, or on both sides of a change of the clock", () => {
    for (const jump of [8 * HOUR, -8 * HOUR]) {
      const w = world();
      w.see(down, down);
      w.wait(jump);
      expect(w.see(down, down)).toEqual([]);
      expect(w.see(down)).toEqual(both("pulso_down"));
    }
  });

  it("survives a restart without telling it again", () => {
    const w = world();
    w.see(down, down, down);
    w.restart();
    expect(w.see(down, down, down, down)).toEqual([]);
    w.restart();
    expect(w.see(ok, ok)).toEqual(both("pulso_recovered"));
    w.restart();
    expect(w.see(ok, ok, ok)).toEqual([]);
  });

  it("is told again after 1, 6 and 24 hours, and no more", () => {
    const w = world();
    w.see(down, down, down);
    const told: number[] = [];
    for (let hour = 1; hour <= 72; hour++) {
      w.wait(HOUR - MINUTE);
      if (w.see(down).length > 0) told.push(hour);
    }
    expect(told).toEqual([1, 6, 24]);
  });

  it("does not repeat the reminders of the time that a probe was off", () => {
    const w = world();
    w.see(down, down, down);
    w.wait(2 * DAY);
    expect(w.see(down)).toEqual(both("pulso_still_down"));
    expect(w.see(down, down)).toEqual([]);
  });

  it("that comes back soon is told, and its end waits for 30 minutes without failures", () => {
    const w = world();
    w.see(down, down, down, ok, ok);
    expect(w.see(down, down, down)).toEqual(both("pulso_down"));
    expect(w.state.outage.again).toBe(true);
    // Up and down every few minutes: nothing more.
    for (let i = 0; i < 4; i++) expect(w.see(...times(10, ok), down)).toEqual([]);
    expect(w.see(...times(30, ok))).toEqual([]);
    expect(w.see(ok)).toEqual(both("pulso_recovered"));
  });
});

describe("a server that answers but does not work", () => {
  it("is told apart from one that is down", () => {
    const w = world();
    expect(w.see(stalled, stalled, stalled)).toEqual(both("pulso_down", "stalled"));
    expect(w.see(ok, ok)).toEqual(both("pulso_recovered", "stalled"));
  });

  it("gets worse without a recovery in between", () => {
    const w = world();
    w.see(stalled, stalled, stalled);
    expect(w.see(down, down, down)).toEqual(both("pulso_down", "down"));
    expect(w.see(ok, ok)).toEqual(both("pulso_recovered", "down"));
    expect(w.state.reports.map((r: { kind: string }) => r.kind)).toEqual(["stalled", "down"]);
  });

  it("ends an outage, because it answers", () => {
    const w = world();
    w.see(down, down, down);
    expect(w.see(stalled, stalled)).toEqual(both("pulso_recovered", "down"));
    expect(w.see(stalled)).toEqual(both("pulso_down", "stalled"));
  });
});

describe("a destination that fails", () => {
  it("gets the message later, and the others do not get it twice", () => {
    const w = world();
    w.failing.add("a");
    expect(w.see(down, down, down)).toEqual(["b pulso_down down"]);
    expect(w.see(...times(5, down))).toEqual([]);
    w.failing.clear();
    w.wait(10 * MINUTE);
    expect(w.see(down)).toEqual(["a pulso_down down"]);
  });

  it("does not hear a recovery of what it never heard", () => {
    const w = world();
    w.failing.add("a");
    w.see(down, down, down);
    w.failing.clear();
    expect(w.see(ok, ok)).toEqual(["b pulso_recovered down"]);
    w.wait(DAY);
    expect(w.see(ok)).toEqual([]);
  });

  it("gets a recovery that failed, unless Pulso is down again or a day passed", () => {
    const later = world();
    later.see(down, down, down);
    later.failing.add("a");
    later.see(ok, ok);
    later.failing.clear();
    later.wait(MINUTE);
    expect(later.see(ok)).toEqual(["a pulso_recovered down"]);

    const old = world();
    old.see(down, down, down);
    old.failing.add("a");
    old.see(ok, ok);
    for (let i = 0; i < 30; i++) {
      old.wait(HOUR);
      old.see(ok);
    }
    expect(old.state.recoveries).toEqual([]);
  });

  it("waits longer each time, and as long as it asks for up to an hour", () => {
    const w = world();
    w.see(down, down, down);
    const { outage } = w.state;
    const message = { id: `${outage.id}-still-1`, destination: "a", kind: "pulso_still_down" };
    const waits = [undefined, undefined, 9 * HOUR].map((wait) => {
      tracker.settleMessage(w.state, message, { ok: false, wait }, w.now());
      return outage.notices.a.nextAt - w.now();
    });
    expect(waits).toEqual([30_000, MINUTE, HOUR]);
  });
});

it("keeps a bounded list of outages for Pulso", () => {
  const w = world();
  for (let i = 0; i < 40; i++) {
    w.see(down, down, down, ok, ok);
    w.wait(HOUR);
  }
  expect(w.state.reports).toHaveLength(tracker.MAX_REPORTS);
});
