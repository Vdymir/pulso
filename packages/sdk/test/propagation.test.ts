// Which requests get a traceparent header: the cases that every SDK runs (protocol/fixtures/trace-propagation.json).
import { afterEach, describe, expect, it } from "bun:test";
import cases from "../../../protocol/fixtures/trace-propagation.json" with { type: "json" };
import { createPulso } from "../src/index.js";
import type { PerformanceOptions } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const clients: ReturnType<typeof createPulso>[] = [];
const make = (performance: PerformanceOptions, more: Record<string, unknown> = {}) => {
  const server = fakeServer();
  const client = createPulso(options({ fetch: server.fetch, performance: { webVitals: false, ...performance }, ...more }));
  clients.push(client);
  return client;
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
});
