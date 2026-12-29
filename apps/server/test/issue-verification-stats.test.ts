import { describe, expect, it } from "bun:test";
import { createTally, isEnough, neededDays, outcomeOf, type Sample } from "../src/issue-verification-stats.ts";
import { criticalValue } from "../src/release-comparison-stats.ts";
import { random, type Truth, watch } from "./helpers/issue-verification-sim.ts";

const z = criticalValue(56);
const sample = (days: number, errorDays: number, design = 1): Sample => ({ people: 1000, days, errorDays, design });

it("needs days of use in proportion to how rare the issue was", () => {
  const needed = [0.1, 0.01, 0.001].map((rate) => neededDays(sample(1e6, 1e6 * rate), sample(0, 0), 0, z)!);
  // The errors that would have been expected in them: about eleven, however common it was.
  expect(needed.map((days, i) => Math.round(days * [0.1, 0.01, 0.001][i]!))).toEqual([10, 11, 11]);
  for (const [i, rate] of [0.1, 0.01, 0.001].entries()) {
    const before = sample(1e6, 1e6 * rate);
    expect(isEnough(before, sample(needed[i]!, 0), 0, z)).toBe(true);
    expect(isEnough(before, sample(needed[i]! - 1, 0), 0, z)).toBe(false);
  }
  // Few errors before leave the earlier rate in doubt, and the same people on both sides too.
  expect(neededDays(sample(1000, 10), sample(0, 0), 0, z)!).toBeGreaterThan(needed[1]!);
  expect(neededDays(sample(1e4, 100), sample(0, 0), 1000, z)!).toBeGreaterThan(neededDays(sample(1e4, 100), sample(0, 0), 0, z)!);
  expect(neededDays(sample(1000, 0), sample(0, 0), 0, z)).toBeNull();
});

it("concludes nothing, good or bad, before the absence of errors would mean something", () => {
  const before = sample(1e5, 1e3);
  const outcome = (days: number, errors: number) => outcomeOf(before, sample(days, errors), 0, z);
  expect([outcome(500, 0), outcome(500, 20)]).toEqual(["little", "little"]);
  expect([outcome(4000, 0), outcome(4000, 1), outcome(4000, 40)]).toEqual(["none", "lower", "same"]);
  // Half of the 40 that were expected is the limit.
  expect([outcome(1500, 7), outcome(1500, 8)]).toEqual(["unclear", "same"]);
});

it("does not take the same person every day for many people", () => {
  const tally = createTally();
  for (let person = 0; person < 100; person++) for (let day = 0; day < 10; day++) tally.day(`u${person}`);
  const errors = (who: (i: number) => string) => tally.sample(Array.from({ length: 50 }, (_, i) => who(i)));
  expect(errors((i) => `u${i}`).design).toBe(1);
  // Five people with it each day are worth what five errors are.
  expect(errors((i) => `u${i % 5}`).design).toBeCloseTo(10.1, 1);
});

describe("with a known truth, looking once a day for two weeks", () => {
  // The larger runs behind the figures of the guide are described in protocol/issue-verification.md.
  const RUNS = 60;
  const seen = (truth: Truth) => {
    const next = random(412);
    const runs = Array.from({ length: RUNS }, () => watch(truth, next));
    return (state: string) => runs.filter((states) => (states as string[]).includes(state)).length;
  };
  const app = { people: 600, rate: 0.03 };
  // Each truth is seconds of plain arithmetic, and CI is several times slower than a laptop.
  const SLOW = 30_000;
  for (const uneven of [0, 0.9])
    describe(uneven ? "when a few people have most errors" : "when everybody has the same rate", () => {
      it(
        "does not verify a fix that does nothing",
        () => {
          const useless = seen({ ...app, uneven, left: 1 });
          expect([useless("verified"), useless("improved"), useless("regressed")]).toEqual([0, 0, 0]);
          expect(useless("persists")).toBeGreaterThan(RUNS / 2);
        },
        SLOW,
      );
      it(
        "does not verify a fix that leaves half of the errors",
        () => {
          expect(seen({ ...app, uneven, left: 0.5 })("verified")).toBe(0);
        },
        SLOW,
      );
      it(
        "verifies a fix that leaves none",
        () => {
          const perfect = seen({ ...app, uneven, left: 0 });
          expect([perfect("persists"), perfect("improved"), perfect("regressed")]).toEqual([0, 0, 0]);
          expect(perfect("verified")).toBeGreaterThan(RUNS / 2);
        },
        SLOW,
      );
    });
});
