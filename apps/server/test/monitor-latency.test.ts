// Percentiles of merged buckets against the exact ones of the raw values.
import { expect, it } from "bun:test";
import {
  addLatency,
  LATENCY_ERROR,
  latencyPercentile,
  mergeLatencies,
  noLatencies,
  packLatencies,
  unpackLatencies,
} from "../src/monitor-latency.ts";
import { percentile } from "../src/util.ts";

/** Numbers from 0 to 1 that are the same in every run (mulberry32). */
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

it("merges buckets into the percentiles of all their checks, and not into an average", () => {
  const random = randomFrom(7);
  const shapes: Record<string, () => number> = {
    fast: () => 1 + random() * 20,
    spread: () => Math.exp(random() * Math.log(30_000)),
    "two groups": () => (random() < 0.9 ? 80 + random() * 10 : 4_000 + random() * 2_000),
    slow: () => 25_000 + random() * 10_000,
  };
  for (const [name, next] of Object.entries(shapes)) {
    const raw: number[] = [];
    const merged = noLatencies();
    // Buckets of very different sizes, each packed and read as the database does.
    for (const size of [1, 60, 3, 1_440, 24, 700]) {
      const bucket = noLatencies();
      for (let i = 0; i < size; i++) {
        const value = Math.round(next());
        raw.push(value);
        addLatency(bucket, value);
      }
      mergeLatencies(merged, unpackLatencies(packLatencies(bucket)));
    }
    raw.sort((a, b) => a - b);
    for (const p of [0, 0.5, 0.95, 0.99, 1]) {
      const [exact, told] = [percentile(raw, p)!, latencyPercentile(merged, p)!];
      expect([name, p, Math.abs(told - exact) <= exact * LATENCY_ERROR + 1]).toEqual([name, p, true]);
    }
  }
});

it("keeps every duration that a check may have, and nothing without values", () => {
  expect(latencyPercentile(noLatencies(), 0.5)).toBeNull();
  expect(packLatencies(noLatencies())).toBeNull();
  for (const value of [0, 1, 2, 50, 999, 30_000, 35_000]) {
    const counts = noLatencies();
    addLatency(counts, value);
    expect(Math.abs(latencyPercentile(counts, 0.95)! - value)).toBeLessThanOrEqual(value * LATENCY_ERROR + 1);
  }
  const absurd = noLatencies();
  addLatency(absurd, 1e12);
  expect(latencyPercentile(absurd, 0.5)).toBeGreaterThan(300_000);
});
