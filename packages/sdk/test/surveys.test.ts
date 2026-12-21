import { afterEach, describe, expect, it, setSystemTime, vi } from "bun:test";
import { createPulso, memoryStorage } from "../src/index.js";
import type { StorageAdapter } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const clients: { close(): void }[] = [];
const make = (...args: Parameters<typeof createPulso>) => {
  const c = createPulso(...args);
  clients.push(c);
  return c;
};
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  setSystemTime();
  vi.restoreAllMocks();
});

const nps = {
  id: "nps",
  type: "nps",
  prompt: "How likely are you to recommend us?",
  required: true,
  lowLabel: "No",
  highLabel: "Yes",
};
const checkout = { id: "s_checkout", name: "Checkout", trigger: "checkout_completed", questions: [nps] };
const anytime = {
  id: "s_any",
  name: "Any time",
  trigger: null,
  questions: [{ id: "uses", type: "multiple", prompt: "What do you use?", required: false, choices: ["Charts", "Alerts"] }],
};

type Reply = { status?: number; json?: unknown } | "network-error";

/** A server with surveys: `list` answers `/v1/surveys`, `respond` answers `/v1/surveys/responses`. */
const surveyServer = (
  setup: { list?: () => Reply; respond?: (body: any) => Reply } = {},
): ReturnType<typeof fakeServer> & { fetches: () => any[]; responses: () => any[] } => {
  const server = fakeServer((path, body) => {
    if (path === "/v1/surveys") return setup.list?.() ?? { json: { surveys: [checkout, anytime] } };
    if (path === "/v1/surveys/responses") return setup.respond?.(body) ?? { json: { accepted: true } };
    if (path === "/v1/flags") return { json: { flags: {} } };
    return { json: { accepted: 1 } };
  });
  return {
    ...server,
    fetches: () => server.calls.filter((c) => c.path === "/v1/surveys").map((c) => c.body),
    responses: () => server.calls.filter((c) => c.path === "/v1/surveys/responses").map((c) => c.body),
  };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("Fetching surveys", () => {
  it("asks with the identity and platform the events use, and decodes the list", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    await c.identify("user-1");
    const list = await c.surveys();
    expect(list.map((s) => s.id)).toEqual(["s_checkout", "s_any"]);
    expect(list[0] as unknown).toEqual(checkout);
    expect(list[1]!.trigger).toBeNull();
    const call = server.calls.find((x) => x.path === "/v1/surveys")!;
    expect(call.key).toBe("pk_test_123");
    expect(call.contentType).toMatch(/^text\/plain/);
    expect(call.body).toEqual({ platform: "ios", appVersion: "1.2.0", userId: "user-1", anonymousId: c.getAnonymousId() });
  });

  it("caches the list, runs one fetch at a time and refreshes after the flag refresh interval", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    const [a, b] = await Promise.all([c.surveys(), c.surveys()]);
    expect(a).toEqual(b);
    await c.surveys();
    expect(server.fetches()).toHaveLength(1);
    setSystemTime(new Date(Date.now() + 5 * 60_000 + 1));
    await c.surveys();
    expect(server.fetches()).toHaveLength(2);
  });

  it("follows refreshIntervalMs when the app sets one", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch, refreshIntervalMs: 60 * 60_000 }));
    await c.surveys();
    setSystemTime(new Date(Date.now() + 30 * 60_000));
    await c.surveys();
    expect(server.fetches()).toHaveLength(1);
    setSystemTime(new Date(Date.now() + 31 * 60_000));
    await c.surveys();
    expect(server.fetches()).toHaveLength(2);
  });

  it("keeps the previous list on a network error or an unexpected reply", async () => {
    let reply: Reply = { json: { surveys: [checkout] } };
    const server = surveyServer({ list: () => reply });
    const c = make(options({ fetch: server.fetch }));
    expect(await c.surveys()).toHaveLength(1);
    for (const next of ["network-error", { status: 500, json: {} }, { json: { nope: true } }] as Reply[]) {
      reply = next;
      setSystemTime(new Date(Date.now() + 6 * 60_000));
      expect((await c.surveys()).map((s) => s.id)).toEqual(["s_checkout"]);
    }
    expect(server.fetches()).toHaveLength(4);
  });

  it("drops the cache after identify and reset", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    await c.surveys();
    await c.identify("user-1");
    await c.surveys();
    await c.reset();
    await c.surveys();
    expect(server.fetches().map((b) => b.userId)).toEqual([undefined, "user-1", undefined]);
    expect(server.fetches()[2].anonymousId).not.toBe(server.fetches()[0].anonymousId);
  });

  it("returns nothing and makes no request without analytics consent or on a disabled or closed client", async () => {
    const server = surveyServer();
    const denied = make(options({ fetch: server.fetch, consent: { analytics: false } }));
    expect(await denied.surveys()).toEqual([]);
    expect(await denied.completeSurvey("s_checkout", { nps: 9 })).toBe("ignored");
    expect(await denied.surveyShown("s_checkout")).toBe("ignored");
    const disabled = make(options({ fetch: server.fetch, enabled: false }));
    expect(await disabled.surveys()).toEqual([]);
    expect(await disabled.dismissSurvey("s_checkout")).toBe("ignored");
    expect(disabled.pendingSurveyResponses()).toBe(0);
    const closed = make(options({ fetch: server.fetch }));
    closed.close();
    expect(await closed.surveys()).toEqual([]);
    expect(await closed.dismissSurvey("s_checkout")).toBe("ignored");
    expect(server.fetches()).toHaveLength(0);
    expect(server.responses()).toHaveLength(0);
  });
});

describe("Lenient decoding", () => {
  it("skips unknown optional questions, and surveys that become unusable", async () => {
    const future = { id: "slider", type: "slider", prompt: "Drag it", required: false };
    const server = surveyServer({
      list: () => ({
        json: {
          surveys: [
            { ...checkout, id: "optional_unknown", questions: [future, nps] },
            { ...checkout, id: "required_unknown", questions: [{ ...future, required: true }, nps] },
            { ...checkout, id: "only_unknown", questions: [future] },
            { ...checkout, id: "bad_choices", questions: [{ ...anytime.questions[0], choices: "Charts", required: true }] },
            { id: 42, name: "no id", trigger: null, questions: [nps] },
            "not a survey",
            { ...anytime, trigger: 7 },
          ],
        },
      }),
    });
    const c = make(options({ fetch: server.fetch }));
    const list = await c.surveys();
    expect(list.map((s) => s.id)).toEqual(["optional_unknown", "s_any"]);
    expect(list[0]!.questions.map((q) => q.id)).toEqual(["nps"]);
    expect(list[1]!.trigger).toBeNull();
  });
});

describe("Local exclusion", () => {
  it("leaves out dismissed and completed surveys across a restart, but not shown ones", async () => {
    const storage = memoryStorage();
    const server = surveyServer();
    const first = make(options({ fetch: server.fetch, storage }));
    await first.surveys();
    expect(await first.surveyShown("s_any")).toBe("sent");
    expect((await first.surveys()).map((s) => s.id)).toEqual(["s_checkout", "s_any"]);
    expect(await first.dismissSurvey("s_any")).toBe("sent");
    expect((await first.surveys()).map((s) => s.id)).toEqual(["s_checkout"]);
    expect(await first.completeSurvey("s_checkout", { nps: 9 })).toBe("sent");
    expect(await first.surveys()).toEqual([]);
    expect(server.fetches()).toHaveLength(1);
    first.close();

    const second = make(options({ fetch: server.fetch, storage }));
    expect(await second.surveys()).toEqual([]);
    await second.reset();
    expect((await second.surveys()).map((s) => s.id)).toEqual(["s_checkout", "s_any"]);
  });

  it("excludes a survey before the server confirms the outcome", async () => {
    const server = surveyServer({ respond: () => "network-error" });
    const c = make(options({ fetch: server.fetch }));
    await c.surveys();
    expect(await c.dismissSurvey("s_any")).toBe("queued");
    expect((await c.surveys()).map((s) => s.id)).toEqual(["s_checkout"]);
  });

  it("forgets exclusions when another user starts the app", async () => {
    const storage = memoryStorage();
    const server = surveyServer();
    const first = make(options({ fetch: server.fetch, storage, user: { id: "ana" } }));
    await first.dismissSurvey("s_any");
    first.close();
    const same = make(options({ fetch: server.fetch, storage, user: { id: "ana" } }));
    expect((await same.surveys()).map((s) => s.id)).toEqual(["s_checkout"]);
    same.close();
    const other = make(options({ fetch: server.fetch, storage, user: { id: "bea" } }));
    expect((await other.surveys()).map((s) => s.id)).toEqual(["s_checkout", "s_any"]);
  });
});

describe("Triggers", () => {
  it("opens a survey once when track records its trigger event, without blocking track", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    const seen: string[] = [];
    c.onSurvey((s) => seen.push(s.id));
    c.track("checkout_completed");
    expect(seen).toEqual([]);
    await vi.waitFor(() => expect(seen).toEqual(["s_checkout"]));
    c.track("checkout_completed");
    c.track("other_event");
    await tick();
    expect(seen).toEqual(["s_checkout"]);
    expect(server.fetches()).toHaveLength(1);
  });

  it("fetches first when the cache is empty and counts autocaptured events", async () => {
    const server = surveyServer({ list: () => ({ json: { surveys: [{ ...checkout, trigger: "campaign_open" }] } }) });
    const c = make(options({ fetch: server.fetch }));
    const seen: string[] = [];
    const stop = c.onSurvey((s) => seen.push(s.id));
    c.trackCampaign({ source: "newsletter" });
    await vi.waitFor(() => expect(seen).toEqual(["s_checkout"]));
    stop();
  });

  it("counts lifecycle autocapture events as triggers", async () => {
    const server = surveyServer({ list: () => ({ json: { surveys: [{ ...checkout, trigger: "app_opened" }] } }) });
    const listeners = new Set<(state: string) => void>();
    const appState = {
      currentState: "active",
      addEventListener: (_type: "change", listener: (state: string) => void) => {
        listeners.add(listener);
        return { remove: () => void listeners.delete(listener) };
      },
    };
    const c = make(options({ fetch: server.fetch, appState, autocapture: { lifecycle: true } }));
    const seen: string[] = [];
    c.onSurvey((s) => seen.push(s.id));
    await c.ready;
    await vi.waitFor(() => expect(seen).toEqual(["s_checkout"]));
  });

  it("never fires surveys without a trigger, excluded surveys or removed listeners", async () => {
    const server = surveyServer({ list: () => ({ json: { surveys: [checkout, { ...anytime, trigger: null }] } }) });
    const c = make(options({ fetch: server.fetch }));
    const seen: string[] = [];
    const stop = c.onSurvey((s) => seen.push(s.id));
    await c.dismissSurvey("s_checkout");
    c.track("checkout_completed");
    c.track("null");
    await tick();
    stop();
    expect(seen).toEqual([]);
  });

  it("stops after a listener is removed", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    const seen: string[] = [];
    c.onSurvey((s) => seen.push("kept " + s.id));
    const stop = c.onSurvey((s) => seen.push("removed " + s.id));
    stop();
    c.track("checkout_completed");
    await vi.waitFor(() => expect(seen).toEqual(["kept s_checkout"]));
  });

  it("does not fetch for triggers until a listener exists, then prefetches", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    c.track("checkout_completed");
    await tick();
    expect(server.fetches()).toHaveLength(0);
    c.onSurvey(() => undefined);
    await vi.waitFor(() => expect(server.fetches()).toHaveLength(1));
  });

  it("never fires or fetches without analytics consent", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch, consent: { analytics: false } }));
    const seen: string[] = [];
    c.onSurvey((s) => seen.push(s.id));
    c.track("checkout_completed");
    await tick();
    expect(seen).toEqual([]);
    expect(server.fetches()).toHaveLength(0);
    c.setConsent({ analytics: true });
    c.track("checkout_completed");
    await vi.waitFor(() => expect(seen).toEqual(["s_checkout"]));
  });

  it("keeps firing other listeners when one throws", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    const seen: string[] = [];
    c.onSurvey(() => {
      throw new Error("broken listener");
    });
    c.onSurvey((s) => seen.push(s.id));
    c.track("checkout_completed");
    await vi.waitFor(() => expect(seen).toEqual(["s_checkout"]));
  });
});

describe("Outcome outbox", () => {
  it("sends each outcome with its identity, session and context", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch, user: { id: "user-1" } }));
    await c.ready;
    const before = Date.now();
    expect(await c.surveyShown("s_checkout")).toBe("sent");
    expect(await c.completeSurvey("s_checkout", { nps: 9, uses: ["Charts"], why: "Fast" })).toBe("sent");
    const [shown, completed] = server.responses();
    const common = {
      surveyId: "s_checkout",
      userId: "user-1",
      anonymousId: c.getAnonymousId(),
      sessionId: c.getSessionId(),
      platform: "ios",
      appVersion: "1.2.0",
    };
    expect(shown).toEqual({ ...common, id: expect.stringMatching(UUID), kind: "shown", ts: expect.any(Number) });
    expect(completed).toEqual({
      ...common,
      id: expect.stringMatching(UUID),
      kind: "completed",
      ts: expect.any(Number),
      answers: { nps: 9, uses: ["Charts"], why: "Fast" },
    });
    expect(shown.ts).toBeGreaterThanOrEqual(before);
    expect(shown.id).not.toBe(completed.id);
  });

  it("retries network errors, 429 and 5xx with the same id, in order", async () => {
    const replies: Reply[] = ["network-error", { status: 500, json: {} }, { status: 429, json: {} }, { status: 408, json: {} }];
    const server = surveyServer({ respond: () => replies.shift() ?? { json: { accepted: true } } });
    const c = make(options({ fetch: server.fetch }));
    expect(await c.surveyShown("s_checkout")).toBe("queued");
    expect(await c.dismissSurvey("s_checkout")).toBe("queued");
    expect(c.pendingSurveyResponses()).toBe(2);
    await c.flush();
    await c.flush();
    await c.flush();
    expect(c.pendingSurveyResponses()).toBe(0);
    const sent = server.responses();
    const shownIds = new Set(sent.filter((b) => b.kind === "shown").map((b) => b.id));
    expect(shownIds.size).toBe(1);
    expect(sent.map((b) => b.kind)).toEqual(["shown", "shown", "shown", "shown", "shown", "dismissed"]);
  });

  it("drops an outcome the server refuses with 422 or 404 and goes on", async () => {
    const server = surveyServer({
      respond: (body) =>
        body.surveyId === "gone"
          ? { status: 404, json: { error: "unknown survey" } }
          : body.kind === "completed"
            ? { status: 422, json: { error: "Invalid answers" } }
            : { json: { accepted: true } },
    });
    const c = make(options({ fetch: server.fetch }));
    expect(await c.surveyShown("gone")).toBe("dropped");
    expect(await c.completeSurvey("s_checkout", { nps: 42 })).toBe("dropped");
    expect(await c.dismissSurvey("s_any")).toBe("sent");
    expect(c.pendingSurveyResponses()).toBe(0);
    expect(server.responses()).toHaveLength(3);
  });

  it("persists the outbox across a restart and sends it with the same id", async () => {
    const storage = memoryStorage();
    let online = false;
    const server = surveyServer({ respond: () => (online ? { json: { accepted: true } } : "network-error") });
    const first = make(options({ fetch: server.fetch, storage }));
    expect(await first.completeSurvey("s_checkout", { nps: 10 })).toBe("queued");
    const queuedId = server.responses()[0].id;
    first.close();

    online = true;
    const second = make(options({ fetch: server.fetch, storage }));
    await second.ready;
    await second.flush();
    expect(second.pendingSurveyResponses()).toBe(0);
    expect(server.responses().at(-1)).toMatchObject({ id: queuedId, kind: "completed", answers: { nps: 10 } });
    // Delivered: a third start has nothing left to send.
    second.close();
    const third = make(options({ fetch: server.fetch, storage }));
    await third.ready;
    await third.flush();
    expect(server.responses()).toHaveLength(2);
  });

  it("keeps the outbox after reset and clears it when analytics consent is withdrawn", async () => {
    const storage: StorageAdapter = memoryStorage();
    const server = surveyServer({ respond: () => "network-error" });
    const c = make(options({ fetch: server.fetch, storage }));
    await c.dismissSurvey("s_any");
    await c.reset();
    expect(c.pendingSurveyResponses()).toBe(1);
    c.setConsent({ analytics: false });
    expect(c.pendingSurveyResponses()).toBe(0);
    await c.flush();
    c.close();
    const next = make(options({ fetch: server.fetch, storage }));
    await next.ready;
    await next.flush();
    expect(next.pendingSurveyResponses()).toBe(0);
    expect(server.responses()).toHaveLength(1);
  });

  it("ignores an empty survey ID", async () => {
    const server = surveyServer();
    const c = make(options({ fetch: server.fetch }));
    expect(await c.surveyShown("")).toBe("ignored");
    expect(server.responses()).toHaveLength(0);
  });
});
