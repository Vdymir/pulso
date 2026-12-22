// @vitest-environment happy-dom
import { expect, it } from "bun:test";
import { ago, list, seconds } from "../src/format.ts";

it("lists the versions and platforms of a user readably and in order", () => {
  expect(list("3.2.0,3.1.0,3.2.1")).toBe("3.1.0, 3.2.0, 3.2.1");
  expect(list("3.10.0,3.9.0")).toBe("3.9.0, 3.10.0");
  expect(list("ios,android")).toBe("android, ios");
  expect(list(null)).toBe("—");
  expect(list("")).toBe("—");
});

it("carries a rounded minute instead of printing 60 seconds", () => {
  expect(seconds(59.4)).toBe("59 s");
  expect(seconds(59.6)).toBe("1 min 0 s");
  expect(seconds(539.7)).toBe("9 min 0 s");
  expect(seconds(539.2)).toBe("8 min 59 s");
  expect(seconds(null)).toBe("—");
});

it("keeps the number of an elapsed time next to its unit", () => {
  expect(ago(1_000, 1_000 + 11 * 3_600_000)).toBe("11\u00a0h ago");
});
