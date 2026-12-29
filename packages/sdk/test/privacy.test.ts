import { describe, expect, it } from "bun:test";
import { redact } from "../src/privacy.js";

describe("redact", () => {
  it("finds emails that follow another one or a word that is not one", () => {
    expect(redact("a@b.com1@example.com x@y z@example.com")).toBe("[email][email] x@y [email]");
    expect(redact("<Ana.B+c@mail.example.co.uk>, a@b@c.io")).toBe("<[email]>, a@[email]");
  });

  it("reads long words once", () => {
    // Milliseconds, and about a minute when the cost grows with the square of the length.
    const word = `${"a".repeat(600_000)} @`;
    const started = performance.now();
    expect(redact(word) === word).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
