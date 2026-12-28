import { describe, expect, it } from "bun:test";
import { createCleaner } from "../src/issue-diagnostic-privacy.ts";

const clean = createCleaner({ extraKeys: ["loyalty"], person: ["user-8841", "Ana García", "García", "abc"] });
const text = (raw: string) => clean.text(raw, 2000);

describe("text of a diagnostic package", () => {
  it.each([
    ["an email", "Mail ana.garcia+x@example.com now", "ana.garcia"],
    ["an email with accents", "Mail josé.núñez@correo.es now", "núñez"],
    ["an encoded email", "to=x ana%40example.com", "ana%40"],
    ["an email split by an invisible character", "ana\u200b@exam\u00adple.com", "ana"],
    ["a password", "login failed password=hunter2 for x", "hunter2"],
    ["a password in JSON", `{"password":"hunter2 with \\"quotes\\" hunter3","ok":1}`, "hunter"],
    ["a password in JSON inside a string", `body: "{\\"password\\":\\"hunter2\\",\\"a\\":1}"`, "hunter2"],
    ["a password that was cut off", `{"password":"hunter2`, "hunter2"],
    ["a list of secrets", `apiKeys: ["hunter2", "hunter3"]`, "hunter"],
    ["a phrase", "passphrase: correct horse battery", "horse"],
    ["what the app chose to redact", "loyaltyCard=99887", "99887"],
    ["basic credentials", "Authorization: Basic aHVudGVyMjpodW50ZXIy", "aHVu"],
    ["cookies", "Cookie: a=hunter2; b=hunter3", "hunter"],
    ["a bearer token", "sent Bearer abc.def-hunter2", "hunter2"],
    ["a token with a known prefix", "using ghp_0123456789abcdefghij0123", "ghp_0123"],
    ["a Pulso token", "using pat_0123456789abcdefABCDEF", "pat_0123"],
    ["a random token", "got Zk3v9QpL1xT7bN5mR2wY8cH4dF6gJ0sA", "Zk3v9"],
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIhunter2\n-----END RSA PRIVATE KEY-----", "hunter2"],
    ["the query of a URL", "GET https://api.example.com/a?q=hunter2#hunter3 failed", "hunter"],
    ["the user of a URL", "GET https://hunter2:hunter3@api.example.com/a", "hunter"],
    ["a query without a URL", "GET /search?q=hunter2&city=Lima", "hunter2"],
    ["an ID in a path", "GET /orders/12345 failed", "12345"],
    ["a phone", "call +34 612 345 678 or 612-345-678", "345"],
    ["an IP address", "connect 192.168.10.24.", "192.168"],
    ["an IPv6 address", "connect 2001:db8::ff00:42:8329 refused", "8329"],
    ["a UUID", "order 6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10 missing", "6f1c1d5e"],
    ["a long number", "document 123456789012 missing", "12345678"],
    ["the home folder", "ENOENT /Users/hunter2/app/a.ts and C:\\Users\\hunter2\\app", "hunter2"],
    ["the user's ID", "no cart for USER-8841!", "8841"],
    ["the user's name", "hello Ana García and Mrs García", "Garc"],
    ["a personal field", "address: 12 Main Street, x", "Main"],
    ["a location", "latitude=40.4168", "40.4168"],
  ])("does not keep %s", (_name, raw, leaked) => {
    const result = text(raw);
    expect(result).not.toContain(leaked);
    expect(result).toMatch(/\[\w+\]|:id|\/a\b/);
    // Cleaning again changes nothing, so a marker never hides or eats what is around it.
    expect(text(result)).toBe(result);
  });

  it("keeps what explains an error", () => {
    for (const useful of [
      "Cannot read properties of undefined (reading 'total')",
      "Unexpected token < in JSON at position 0",
      "password: undefined",
      "Platform: ios, template missing, velocity 3",
      "std::runtime_error at 12:34:56",
      "Invalid version 18.1.1, expected 2.4.0+241",
      "step 1/3 of checkout",
    ])
      expect(text(useful)).toBe(useful);
  });

  it("keeps native frames and positions whole", () => {
    const stack = [
      "TypeError: boom",
      "    at pay (app/screens/Checkout.tsx:41:9)",
      "    at render (https://example.invalid/assets/index-3f2a.js?token=hunter2:1:2034)",
      "  at Checkout + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}",
      "  at libcheckout.so + 0x604 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (charge+12)",
      "build_id: 'dbfdf43ad8cb33430e9a822e9146121d2cce4a4f'",
      "    #00 abs 0000007a0f200605 virt 0000000000000605 _kDartIsolateSnapshotInstructions+0x605",
      "  at _ZN5folly6detail16throw_exception_INS_20BadExpectedAccessEEEvv (a.cpp:1)",
      "  at com.shop.TokenStore.password(TokenStore.kt:12)",
    ].join("\n");
    expect(clean.stack(stack, 16_000)).toEqual({ text: stack.replace("?token=hunter2", ""), cut: false });
    expect(clean.stack(stack, 60)).toEqual({ text: stack.split("\n").slice(0, 2).join("\n"), cut: true });
  });

  it("takes a bounded time with hostile text", () => {
    const started = performance.now();
    for (const piece of ["a", "a.", "a@", "eyJ", '\\"', "password", "1 ", "a:", "/1", "0x", "://a", "[", "ab-", "user:"])
      text(piece.repeat(40_000 / piece.length));
    // Far from the seconds that a pattern with exponential cost would take.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("only takes known fields with plain values", () => {
    const record = { status: 500, from: "/cart/9912?x=1", body: "hunter2", to: { deep: "hunter2" }, loyaltyStatus: "x" };
    const allowed = new Set(["status", "from", "to", "loyaltyStatus"]);
    expect(clean.pick(record, allowed)).toEqual({ kept: { status: 500, from: "/cart/:id?x=[redacted]" }, omitted: 3 });
    expect(clean.pick("hunter2", allowed)).toEqual({ kept: {}, omitted: 0 });
  });

  it("only takes hosts and paths that are one", () => {
    expect(clean.host("hunter2@API.example.com:8443")).toBe("api.example.com:8443");
    expect(clean.host("api.example.com/hunter2")).toBeNull();
    expect(clean.host("10.0.0.7")).toBe("[ip]");
    expect(clean.path("/users/ana@example.com/orders/77;s=1?q=2")).toBe("/users/:id/orders/:id");
  });
});
