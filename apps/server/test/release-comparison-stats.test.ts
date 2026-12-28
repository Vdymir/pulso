import { expect, it } from "bun:test";
import { compareQuantiles, compareShares, criticalValue, type Measured, quantiles } from "../src/release-comparison-stats.ts";

const measured = (users: number, each: number, value: (user: number, i: number) => number): Measured =>
  new Map(Array.from({ length: users }, (_, u) => [`u${u}`, Array.from({ length: each }, (_, i) => value(u, i))]));

it("asks more of each comparison when several are read together", () => {
  expect(criticalValue(1)).toBeCloseTo(1.95996, 4);
  expect(criticalValue(2)).toBeCloseTo(2.2414, 4);
  expect(criticalValue(20)).toBeCloseTo(3.02334, 4);
  const [a, b] = [
    { users: 200, count: 20 },
    { users: 200, count: 35 },
  ];
  expect(compareShares(a, b, { higherIs: "worse" }).result).toBe("worse");
  expect(compareShares(a, b, { higherIs: "worse", family: 10 }).result).toBe("no_clear_difference");
  expect(compareShares(a, b, { higherIs: "better" }).result).toBe("better");
});

it("bounds a median as the order statistics of independent people do", () => {
  const p50 = quantiles(
    measured(1000, 1, (u) => u),
    criticalValue(1),
  )(0.5)!;
  // 1.96 · √(0.25 / 1000) = 3.1 points of rank on each side.
  expect(p50.value).toBeCloseTo(499.5, 1);
  expect(p50.low!).toBeCloseTo(499.5 - 31, 0);
  expect(p50.high!).toBeCloseTo(499.5 + 31, 0);
});

it("does not take many measurements of the same person for more evidence", () => {
  const z = criticalValue(1);
  const width = (side: Measured) => {
    const { low, high } = quantiles(side, z)(0.5)!;
    return high! - low!;
  };
  const alone = width(measured(100, 1, (u) => u));
  expect(width(measured(100, 20, (u) => u))).toBeCloseTo(alone, -1);
  expect(width(measured(100, 20, (u, i) => (u * 7 + i * 5) % 100))).toBeLessThan(alone / 2);
});

it("says that the tail is too thin instead of giving a p95 without an upper end", () => {
  const z = criticalValue(1);
  const small = quantiles(
    measured(40, 1, (u) => u),
    z,
  );
  expect(small(0.95)!.high).toBeNull();
  expect(compareQuantiles(small(0.95), small(0.95), 40)).toMatchObject({ result: "insufficient", reason: "wide_tail" });
  expect(compareQuantiles(small(0.5), small(0.5), 40)).toMatchObject({ result: "no_clear_difference", change: 0 });
  expect(compareQuantiles(small(0.5), small(0.5), 29).reason).toBe("few_users");
});
