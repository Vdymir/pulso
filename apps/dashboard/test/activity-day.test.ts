// @vitest-environment happy-dom
import { expect, it } from "bun:test";
import { dayOf } from "../src/Security.tsx";

it("groups activity by the reader's day, also when the clock changes", () => {
  const now = new Date(2026, 2, 30, 9).getTime();
  expect(dayOf(new Date(2026, 2, 30, 0, 1).getTime(), now)).toBe("Today");
  expect(dayOf(new Date(2026, 2, 29, 23, 59).getTime(), now)).toBe("Yesterday");
  expect(dayOf(new Date(2026, 2, 29, 0, 1).getTime(), now)).toBe("Yesterday");
  expect(dayOf(new Date(2026, 2, 28, 23, 59).getTime(), now)).toBe("Saturday, March 28, 2026");
  // A server clock slightly ahead must not invent a day.
  expect(dayOf(now + 60_000, now)).toBe("Today");
});
