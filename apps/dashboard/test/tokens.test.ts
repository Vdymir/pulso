import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// Copied and not imported, so each app builds alone. Without this check the two copies drift apart unnoticed.
it("shares its colors, fonts and corners with the website", () => {
  expect(read("src/tokens.css")).toBe(read("../website/src/tokens.css"));
});
