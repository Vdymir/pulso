import { afterEach, describe, expect, it, jest, spyOn, vi } from "bun:test";
import { createPulso } from "../src/index.js";
import { options } from "./helpers.js";

const clients: { close(): void }[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  jest.useRealTimers();
  vi.restoreAllMocks();
});

const QUEUED = ["/v1/ingest", "/v1/feedback", "/v1/surveys/responses"];

/** A clock the test moves, and a server that throttles the queued uploads while `status` is not 200. */
const setup = (retryAfter: string | null = "60", status = 429) => {
  let elapsed = 0;
  const real = performance.now.bind(performance);
  spyOn(performance, "now").mockImplementation(() => real() + elapsed);
  const calls: { path: string; body: any }[] = [];
  const state = { status, retryAfter };
  const fetch = (async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    const body = JSON.parse(String(init.body));
    calls.push({ path, body });
    if (path === "/v1/flags") return Response.json({ flags: {} });
    if (path === "/v1/surveys") return Response.json({ surveys: [] });
    if (state.status !== 200) {
      const headers: Record<string, string> = state.retryAfter === null ? {} : { "retry-after": state.retryAfter };
      return new Response('{"error":"rate limit exceeded"}', { status: state.status, headers });
    }
    if (path === "/v1/feedback") return Response.json({ id: body.id });
    if (path === "/v1/surveys/responses") return Response.json({ accepted: true });
    return Response.json({ accepted: body.events.length, rejected: 0 });
  }) as unknown as typeof globalThis.fetch;
  const disk = new Map<string, string>();
  const storage = {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => void disk.set(key, value),
    removeItem: (key: string) => void disk.delete(key),
  };
  const client = createPulso(options({ fetch, storage }));
  clients.push(client);
  const sent = (path: string) => calls.filter((c) => c.path === path);
  return {
    client,
    stored: () => [...disk.values()].join(),
    state,
    sent,
    queued: () => calls.filter((c) => QUEUED.includes(c.path)).length,
    ids: (path: string) => sent(path).map((c) => (path === "/v1/ingest" ? c.body.events.map((e: any) => e.id) : [c.body.id])),
    advance: (ms: number) => {
      elapsed += ms;
    },
  };
};

describe("Retry-After", () => {
  it("pauses the three queues, keeps what arrives meanwhile and resumes with the same IDs", async () => {
    const t = setup();
    await t.client.ready;
    t.client.track("first");
    await t.client.flush();
    expect(t.queued()).toBe(1);
    const firstIds = t.ids("/v1/ingest")[0]!;

    // Size trigger, explicit flush, keepalive flush, feedback and survey outcomes: nothing goes out.
    for (let i = 0; i < 60; i++) t.client.track("more");
    await t.client.flush();
    await t.client.flush({ keepalive: true });
    expect(await t.client.sendFeedback({ message: "hello" })).toEqual({ queued: true });
    expect(await t.client.completeSurvey("s1", { q: 1 })).toBe("queued");
    t.client.captureException(new Error("boom"), { fatal: true });
    expect(t.stored()).toContain("boom");
    await t.client.flush();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.queued()).toBe(1);
    expect(t.client.pendingFeedback()).toBe(1);
    expect(t.client.pendingSurveyResponses()).toBe(1);

    // Flags and survey fetches are not limited.
    await t.client.refreshFlags();
    await t.client.surveys();
    expect(t.sent("/v1/flags").length).toBeGreaterThan(0);
    expect(t.sent("/v1/surveys")).toHaveLength(1);

    t.advance(59_000);
    await t.client.flush();
    expect(t.queued()).toBe(1);

    t.state.status = 200;
    t.advance(1_100);
    await t.client.flush();
    const batches = t.ids("/v1/ingest").slice(1);
    expect(batches[0]!.slice(0, firstIds.length)).toEqual(firstIds);
    const all = batches.flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(60);
    expect(t.sent("/v1/feedback")).toHaveLength(1);
    expect(t.sent("/v1/surveys/responses")).toHaveLength(1);
    expect(t.client.pendingFeedback()).toBe(0);
    expect(t.client.pendingSurveyResponses()).toBe(0);
  });

  it("is started by feedback and survey outcomes, and by 503", async () => {
    for (const trigger of ["/v1/feedback", "/v1/surveys/responses"]) {
      const t = setup("60", 503);
      await t.client.ready;
      if (trigger === "/v1/feedback") await t.client.sendFeedback({ message: "hello" });
      else await t.client.completeSurvey("s1", { q: 1 });
      t.client.track("event");
      await t.client.flush();
      expect(t.queued()).toBe(1);
      expect(t.sent(trigger)).toHaveLength(1);
      t.state.status = 200;
      t.advance(60_001);
      await t.client.flush();
      expect(t.ids(trigger)[1]).toEqual(t.ids(trigger)[0]!);
      expect(t.sent("/v1/ingest")).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });

  it("ignores missing and invalid values", async () => {
    for (const value of [null, "", "0", "-5", "1.5", "soon", "60, 60", "Wed, 21 Oct 2015 07:28:00 GMT"]) {
      const t = setup(value);
      await t.client.ready;
      t.client.track("event");
      await t.client.flush();
      await t.client.flush();
      expect([value, t.queued()]).toEqual([value, 2]);
      vi.restoreAllMocks();
    }
    const other = setup("60", 500);
    await other.client.ready;
    other.client.track("event");
    await other.client.flush();
    await other.client.flush();
    expect(other.queued()).toBe(2);
  });

  it("waits one hour at most", async () => {
    for (const value of ["86400", "9".repeat(400)]) {
      const t = setup(value);
      await t.client.ready;
      t.client.track("event");
      await t.client.flush();
      t.advance(3_599_000);
      await t.client.flush();
      expect(t.queued()).toBe(1);
      t.advance(1_100);
      await t.client.flush();
      expect(t.queued()).toBe(2);
      vi.restoreAllMocks();
    }
  });

  it("sends by itself when the pause ends", async () => {
    const t = setup("1");
    await t.client.ready;
    jest.useFakeTimers();
    t.client.track("event");
    await t.client.flush();
    t.state.status = 200;
    t.advance(900);
    jest.advanceTimersByTime(900);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(t.queued()).toBe(1);
    t.advance(200);
    jest.advanceTimersByTime(200);
    jest.useRealTimers();
    for (let i = 0; i < 60 && t.queued() < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(t.queued()).toBe(2);
    expect(t.ids("/v1/ingest")[1]).toEqual(t.ids("/v1/ingest")[0]!);
  });
});
