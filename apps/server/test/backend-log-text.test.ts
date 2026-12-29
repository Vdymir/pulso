// What stays of the text of a log, with texts like the ones that servers write.
import { describe, expect, it } from "bun:test";
import { cleanLogText, TEXT_LIMITS } from "../src/backend-log-text.ts";

const template = (raw: string, hidden: string[] = []) => cleanLogText(raw, false, hidden).template;
const kept = (raw: string, hidden: string[] = []) => cleanLogText(raw, true, hidden).message;

/** Each one has something that must be in neither text. */
const SECRETS: [raw: string, secret: RegExp][] = [
  ["login failed for ana.perez@example.invalid", /ana|perez/],
  ["Authorization: Bearer abc.def.ghi-secret", /abc|ghi/],
  ["authorization=Basic dXNlcjpwYXNz rest", /dXNl/],
  ["Cookie: sid=1f9; theme=dark", /1f9|dark/],
  ["connect ETIMEDOUT postgres://admin:hunter2@db.example.invalid:5432/shop?sslkey=abc", /hunter2|admin|sslkey/],
  ["GET https://api.example.invalid/pay?token=abc&email=x#frag failed", /token|email|frag/],
  ["SELECT * FROM users WHERE email = 'ana' AND card = '4242424242424242'", /ana|4242/],
  ["Query failed: insert into payments (name) values ('Ana Pérez')", /Ana|Pérez/],
  ["password=hunter2", /hunter2/],
  ['{"password": "hunter2"', /hunter2/],
  ["password is hunter2", /hunter2/],
  ["api_key: 12ab", /12ab/],
  ["using key sk_live_abcdefghijklmnop1234", /abcdefgh/],
  ["session 9f86d081884c7d659a2feaa0c55ad015 expired", /9f86/],
  ["from 203.0.113.9 and 2001:db8::1", /203\.0|2001/],
  ["call me at +34 600 123 456", /600|456/],
  ["ENOENT /Users/ana/app/config.json and /home/luis/x", /ana|luis/],
  ["card 4242 4242 4242 4242 declined", /4242/],
  ["boom\n    at pay (/srv/secret.js:1:2)", /secret/],
  ["Error: boom at pay (/srv/secret.js:1:2)", /secret/],
  ["Traceback (most recent call last): File secret.py", /secret/],
  ["\u001b[31mpassword\u001b[0m=hunter2", /hunter2/],
  ["pass\u200bword=hunter2", /hunter2/],
];

describe("the text of a log", () => {
  it.each(SECRETS)("does not keep the secret of: %s", (raw, secret) => {
    expect(kept(raw) ?? "").not.toMatch(secret);
    expect(template(raw) ?? "").not.toMatch(secret);
  });

  it("without its variable parts is the same for similar logs", () => {
    const same = (texts: string[], expected: string) => expect(texts.map((t) => template(t))).toEqual(texts.map(() => expected));
    same(["order 4512 failed after 30ms", "order 7 failed after 1.5s"], "order [n] failed after [n]");
    same(["user ana not allowed", "user luis not allowed"], "user [redacted] not allowed");
    same([`cannot find "Ana's cart"`, 'cannot find "x"'], "cannot find [text]");
    same(["retry id=5 queue=mail", "retry id=9 queue=push"], "retry id=[value] queue=[value]");
    same(["job 7f9c24e5-1111-4222-8333-444455556666 lost", "job 00000000-1111-4222-8333-444455556666 lost"], "job [id] lost");
  });

  it("keeps what tells one problem from another", () => {
    expect(template("user not found")).toBe("user not found");
    expect(template("upstream answered with status 503")).toBe("upstream answered with status 503");
    expect(template("can't open the UTF-8 file")).toBe("can't open the UTF-8 file");
    expect(template("select a plan from the list")).toBe("select a plan from the list");
    expect(template("deadlock on SELECT id FROM orders WHERE id = 5")).toBe("deadlock on SELECT orders [sql]");
    expect(kept("order 4512 failed for user ana")).toBe("order 4512 failed for user ana");
  });

  it("takes from JSON and logfmt only the message", () => {
    expect(kept('{"level":"error","msg":"payment failed","user":"ana"}')).toBe("payment failed");
    expect(kept('level=error msg="payment failed" user=ana')).toBe("payment failed");
    expect(kept('{"user":"ana"}')).toBeNull();
    expect(kept('{"user":"ana", "note":"cut')).toBeNull();
    expect(kept("[worker] started")).toBe("[worker] started");
  });

  it("also hides what the app chose", () => {
    expect(kept("tenant=acme failed", ["tenant"])).not.toContain("acme");
    expect(kept("tenant=acme failed")).toContain("acme");
  });

  it("says plainly what it cannot tell: a name in a sentence is one more word", () => {
    expect(template("Ana Pérez cancelled the order")).toBe("Ana Pérez cancelled the order");
  });

  it("is short, and takes a bounded time with hostile text", () => {
    const hidden = Array.from({ length: 50 }, (_, i) => `hidden-${i}`);
    const hostile = [
      "a",
      "a@",
      "'",
      '"',
      "=",
      "password ",
      "x=",
      "1.",
      "::",
      "[",
      "select ",
      "/",
      "at (",
      "+1 ",
      "user a ",
      '{"a":',
    ].map((part) => part.repeat(Math.ceil(4_096 / part.length)));
    const started = performance.now();
    for (const raw of hostile) {
      const { template, message } = cleanLogText(raw, true, hidden);
      expect(template?.length ?? 0).toBeLessThanOrEqual(TEXT_LIMITS.template);
      expect(message?.length ?? 0).toBeLessThanOrEqual(TEXT_LIMITS.message);
    }
    // About 2 ms here. Something quadratic over the whole text would take seconds.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
