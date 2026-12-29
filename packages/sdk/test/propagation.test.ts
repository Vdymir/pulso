// Which requests get a traceparent header: the cases that every SDK runs (protocol/fixtures/trace-propagation.json), and
// what only JavaScript has.
import { afterEach, describe, expect, it, vi } from "bun:test";
import cases from "../../../protocol/fixtures/trace-propagation.json" with { type: "json" };
import { createPulso } from "../src/index.js";
import type { PerformanceOptions } from "../src/index.js";
import { allowsPropagation, parseTraceparent } from "../src/trace.js";
import { fakeServer, options } from "./helpers.js";

const clients: ReturnType<typeof createPulso>[] = [];
const make = (performance: PerformanceOptions, more: Record<string, unknown> = {}) => {
  const server = fakeServer();
  const client = createPulso(options({ fetch: server.fetch, performance: { webVitals: false, ...performance }, ...more }));
  clients.push(client);
  const requests = async () => {
    await client.flush();
    return server.events().filter((e: any) => e.name === "http.request");
  };
  return Object.assign(client, { requests });
};
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});
const API = "https://api.example.invalid";

describe("trace propagation", () => {
  it("follows the shared cases", () => {
    for (const { id, targets, url, send, except } of cases.requests as {
      id: string;
      targets: string[];
      url: string;
      send: boolean;
      except?: string[];
    }[]) {
      const { headers } = make({ tracePropagationTargets: targets }).startRequest("GET", url);
      const expected = send !== (except ?? []).includes("javascript");
      expect([id, Object.keys(headers)]).toEqual([id, expected ? ["traceparent"] : []]);
    }
  });

  it("needs both consents and an open client", () => {
    for (const { id, analytics, performance, closed, send } of cases.states) {
      const c = make({ tracePropagationTargets: [API] }, { consent: { analytics, performance } });
      if (closed) c.close();
      expect([id, "traceparent" in c.startRequest("GET", API).headers]).toEqual([id, send]);
    }
    const c = make({ tracePropagationTargets: [API] });
    c.setConsent({ performance: false });
    expect(c.startRequest("GET", API).headers).toEqual({});
  });

  it("says in the span whether the request got the header, only in apps that list origins", async () => {
    const listed = make({ tracePropagationTargets: [API] });
    listed.startRequest("GET", `${API}/a`).end(200);
    listed.startRequest("GET", "https://other.invalid/b").end(200);
    listed.startSpan("work").end();
    expect((await listed.requests()).map((e: any) => e.propagated)).toEqual([true, false]);
    const none = make({});
    none.startRequest("GET", `${API}/a`).end(200);
    expect("propagated" in (await none.requests())[0]).toBe(false);
  });

  it("tells the backend when the trace was sampled out, and sends nothing of it", async () => {
    const c = make({ tracePropagationTargets: [API], sampleRate: 0 });
    const request = c.startRequest("GET", API);
    expect(request.headers.traceparent).toEndWith("-00");
    request.end(200);
    expect(await c.requests()).toEqual([]);
  });

  it("resolves relative URLs against the page", () => {
    vi.stubGlobal("location", { href: "https://shop.example.invalid/cart" });
    try {
      expect(allowsPropagation(["https://shop.example.invalid"], "/orders")).toBe(true);
      expect(allowsPropagation([API], "/orders")).toBe(false);
      expect(allowsPropagation([API], "//api.example.invalid/orders")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves the header of the app in a request, and says that its own did not go", async () => {
    const g = globalThis as { fetch: typeof fetch };
    const original = g.fetch;
    const sent: (string | null)[] = [];
    const network = (async (input: RequestInfo, init?: RequestInit) => {
      sent.push(new Headers(init?.headers ?? (input as Request).headers).get("traceparent"));
      return new Response("{}");
    }) as typeof fetch;
    g.fetch = network;
    try {
      const c = make({ instrumentFetch: true, tracePropagationTargets: [API] });
      await vi.waitFor(() => expect(g.fetch).not.toBe(network));
      await fetch(`${API}/a`, { headers: { Traceparent: "of-the-app" } });
      await fetch(new Request(`${API}/b`, { headers: { traceparent: "of-the-app" } }));
      await fetch(`${API}/c`);
      const spans = await c.requests();
      expect(spans.map((e: any) => e.propagated)).toEqual([false, false, true]);
      expect(sent).toEqual(["of-the-app", "of-the-app", `00-${spans[2].traceId}-${spans[2].spanId}-01`]);
    } finally {
      g.fetch = original;
    }
  });

  it("reads a parent as W3C says", () => {
    const [trace, span] = ["a".repeat(32), "b".repeat(16)];
    const read = (header: string) => parseTraceparent(header)?.sampled ?? null;
    expect(read(`00-${trace}-${span}-01`)).toBe(true);
    // The other bits of the flags mean something else.
    expect([read(`00-${trace}-${span}-03`), read(`00-${trace}-${span}-02`)]).toEqual([true, false]);
    expect([read(`01-${trace}-${span}-01`), read(`cc-${trace}-${span}-00-more`)]).toEqual([true, false]);
    for (const bad of [
      `ff-${trace}-${span}-01`,
      `00-${trace}-${span}-01-more`,
      `01-${trace}-${span}-01more`,
      `00-${trace.toUpperCase()}-${span}-01`,
      `00-${"0".repeat(32)}-${span}-01`,
      `00-${trace}-${"0".repeat(16)}-01`,
      `00-${trace}-${span}`,
    ])
      expect([bad, parseTraceparent(bad)]).toEqual([bad, null]);
  });
});
