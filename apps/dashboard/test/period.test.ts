// @vitest-environment happy-dom
import { expect, it } from "bun:test";
import { completeDays, daysToCompare, periodText, splitDaily } from "../src/period.ts";

it("compares complete UTC days across a change of month and year", () => {
  const now = Date.UTC(2027, 0, 5, 9);
  expect(completeDays(7, now)).toEqual({ from: "2026-12-29", to: "2027-01-04" });
  expect(completeDays(30, Date.UTC(2028, 2, 10))).toEqual({ from: "2028-02-09", to: "2028-03-09" });
});

it("changes day at midnight in UTC, whatever the local time zone", () => {
  expect(completeDays(7, Date.UTC(2026, 11, 21, 23, 59, 59))).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  expect(completeDays(7, Date.UTC(2026, 11, 22))).toEqual({ from: "2026-12-15", to: "2026-12-21" });
});

it("names the days on screen, today included", () => {
  const now = Date.UTC(2026, 11, 21, 12);
  expect(periodText(30, false, now)).toBe("Nov 22 to Dec 21");
  expect(periodText(7, true, now)).toBe("Dec 15 to Dec 21, compared with the 7 days before");
});

const series = (values: number[]) => values.map((n, i) => ({ day: i, n }));
const active = (row: { n: number }) => row.n > 0;

it("splits a series into two complete periods and the days drawn behind the current ones", () => {
  // Three days: 1 2 3 before, 4 5 6 complete, 7 is today.
  const split = splitDaily(series([1, 2, 3, 4, 5, 6, 7]), 3, active);
  expect(split?.earlier.map((r) => r.n)).toEqual([1, 2, 3]);
  expect(split?.recent.map((r) => r.n)).toEqual([4, 5, 6]);
  // On screen are 5 6 7, so each one sits over the day three days before.
  expect(split?.before.map((r) => r?.n)).toEqual([2, 3, 4]);
  expect(split?.comparable).toBe(true);
});

it("does not compare with a time before the app existed", () => {
  const values = [0, 0, 5, 5, 5, 5, 5];
  const split = splitDaily(series(values), 3, active);
  expect(split?.comparable).toBe(false);
  expect(split?.before.map((r) => r?.n ?? null)).toEqual([null, 5, 5]);
  expect(splitDaily(series(values.map(() => 0)), 3, active)?.comparable).toBe(false);
});

it("refuses an answer that is shorter than what was asked for", () => {
  expect(daysToCompare(3)).toBe(7);
  expect(splitDaily(series([1, 2, 3]), 3, active)).toBeNull();
});
