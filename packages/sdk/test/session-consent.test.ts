import { afterEach, expect, it } from "bun:test";
import { createPulso, memoryStorage } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

// The server creates a session for any event that names one. An error must not name a session the server never heard of.

const clients: { close(): void }[] = [];
const make = (extra: Record<string, unknown>) => {
  const c = createPulso(options(extra));
  clients.push(c);
  return c;
};
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

// Good tests: #235 fixed phantom sessions and incorrect crash-free rates after opt-out.
it("reports errors without a session while analytics is off, and with one after opting in", async () => {
  const server = fakeServer();
  const c = make({ fetch: server.fetch, consent: { analytics: false } });
  c.captureException(new Error("before"), { fatal: true });
  await c.ready;
  c.setConsent({ analytics: true });
  c.captureException(new Error("after"), { fatal: true });
  await c.flush();
  const events = server.events();
  const before = events.find((e) => e.message === "before");
  expect(before.sessionId).toBeUndefined();
  expect(before.anonymousId).toBe(c.getAnonymousId());
  expect(events.find((e) => e.message === "after").sessionId).toBe(c.getSessionId());
  expect(events.find((e) => e.kind === "session_start").sessionId).toBe(c.getSessionId());
});

it("detaches queued errors when opting out drops the start of their session", async () => {
  const server = fakeServer();
  const c = make({ fetch: server.fetch });
  await c.ready;
  c.captureException(new Error("queued"));
  c.setConsent({ analytics: false });
  await c.flush();
  expect(server.events().map((e) => [e.kind, e.sessionId])).toEqual([["error", undefined]]);
});

it("keeps the session of queued errors when its start was already sent", async () => {
  const server = fakeServer();
  const c = make({ fetch: server.fetch });
  await c.flush();
  c.captureException(new Error("queued"));
  c.setConsent({ analytics: false });
  await c.flush();
  expect(server.events().map((e) => [e.kind, e.sessionId])).toEqual([
    ["session_start", c.getSessionId()],
    ["error", c.getSessionId()],
  ]);
});

it.each([
  ["detaches", false],
  ["keeps the session of", true],
])("%s an error restored without analytics, by whether its session had started on the server", async (_name, started) => {
  const storage = memoryStorage();
  let online = started;
  const first = fakeServer(() => (online ? { json: { ok: true } } : "network-error"));
  const a = make({ fetch: first.fetch, storage });
  await a.flush();
  online = false;
  a.captureException(new Error("crash"), { fatal: true });
  await a.flush();
  const session = a.getSessionId();
  a.close();

  const second = fakeServer();
  const b = make({ fetch: second.fetch, storage, consent: { analytics: false } });
  await b.flush();
  expect(second.events().map((e) => [e.message, e.sessionId])).toEqual([["crash", started ? session : undefined]]);
});
