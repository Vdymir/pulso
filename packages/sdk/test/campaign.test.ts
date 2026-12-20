import { afterEach, describe, expect, it } from "bun:test";
import { campaignFromUrl, cleanCampaign, createPulso } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const clients: { close(): void }[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

describe("campaignFromUrl", () => {
  it("reads only utm parameters and never keeps the URL", () => {
    expect(
      campaignFromUrl("https://example.invalid/promo?utm_source=newsletter&utm_medium=email&utm_campaign=launch&token=s3cret"),
    ).toEqual({ source: "newsletter", medium: "email", campaign: "launch" });
    expect(campaignFromUrl("myapp://open?utm_source=%20Partner%20Forum%20&gclid=abc")).toEqual({ source: "Partner Forum" });
    expect(campaignFromUrl("https://example.invalid/?ref=home")).toBeNull();
    expect(campaignFromUrl("https://example.invalid/?utm_term=shoes")).toBeNull();
    expect(campaignFromUrl("::not a url::")).toBeNull();
  });

  it("drops values that look like URLs, queries or emails", () => {
    expect(
      cleanCampaign({ source: "https://ads.example.invalid", medium: "cpc", content: "a=b", term: "me@example.invalid" }),
    ).toEqual({ medium: "cpc" });
    expect(cleanCampaign({ source: "x".repeat(150) })?.source).toHaveLength(100);
  });
});

describe("trackCampaign", () => {
  it("sends a campaign_open event with only campaign fields, in the current session", async () => {
    const server = fakeServer((path) => (path === "/v1/flags" ? { json: { flags: {} } } : { json: { accepted: 1 } }));
    const c = createPulso(options({ fetch: server.fetch }));
    clients.push(c);
    c.setSuperProperties({ plan: "pro", url: "https://example.invalid/private" });
    c.trackCampaign({ source: "ads", medium: "cpc", campaign: "spring", ...({ url: "https://x.invalid" } as object) });
    c.trackCampaign({ term: "only-term" });
    await c.flush();
    const opens = server.events().filter((e: any) => e.name === "campaign_open");
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ kind: "track", sessionId: c.getSessionId() });
    expect(opens[0].props).toEqual({ source: "ads", medium: "cpc", campaign: "spring" });
  });

  it("sends nothing without analytics consent", async () => {
    const server = fakeServer((path) => (path === "/v1/flags" ? { json: { flags: {} } } : { json: { accepted: 1 } }));
    const c = createPulso(options({ fetch: server.fetch, consent: { analytics: false } }));
    clients.push(c);
    c.trackCampaign({ source: "ads" });
    await c.flush();
    expect(server.events().some((e: any) => e.name === "campaign_open")).toBe(false);
  });
});
