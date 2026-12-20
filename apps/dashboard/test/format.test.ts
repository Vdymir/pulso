// @vitest-environment happy-dom
import { expect, it } from "bun:test";
import { list } from "../src/format.ts";

it("lists the versions and platforms of a user readably and in order", () => {
  expect(list("3.2.0,3.1.0,3.2.1")).toBe("3.1.0, 3.2.0, 3.2.1");
  expect(list("3.10.0,3.9.0")).toBe("3.9.0, 3.10.0");
  expect(list("ios,android")).toBe("android, ios");
  expect(list(null)).toBe("—");
  expect(list("")).toBe("—");
});
