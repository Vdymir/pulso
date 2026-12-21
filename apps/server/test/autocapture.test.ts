import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { autocaptureValue, sanitizeAutocapture } from "../src/autocapture.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
let app: ReturnType<typeof createApp>;
let db: DB;
let created: { id: string; publicKey: string };

const ingest = async (events: Record<string, unknown>[]) => {
  const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({ events: events.map((e) => ({ id: shortId(), ts: nowMillis(), anonymousId: "a1", ...e })) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { accepted: number; rejected: number };
};
const stored = (name: string) => {
  const row = db.prepare("SELECT props FROM events WHERE name = ?").get(name) as { props: string | null } | undefined;
  return row ? JSON.parse(row.props ?? "null") : undefined;
};

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Autocapture" }),
  });
  created = (await res.json()) as typeof created;
});

describe("autocapture values", () => {
  it("trims, cuts to 100 characters and drops emails and URLs", () => {
    expect(autocaptureValue("  checkout ")).toBe("checkout");
    expect(autocaptureValue("x".repeat(150))).toHaveLength(100);
    for (const bad of ["me@example.invalid", "https://example.invalid", "app://open", "", "   ", 4, true, null])
      expect(autocaptureValue(bad)).toBeUndefined();
  });

  it("keeps only the listed props with their types", () => {
    expect(sanitizeAutocapture("app_opened", { fromBackground: "true", extra: 1 })).toEqual({});
    expect(sanitizeAutocapture("app_opened", { fromBackground: false })).toEqual({ fromBackground: false });
    expect(sanitizeAutocapture("app_installed", { version: "1.2.0", build: 42 })).toEqual({ version: "1.2.0" });
    expect(sanitizeAutocapture("app_backgrounded", { screen: "Home" })).toEqual({});
    expect(sanitizeAutocapture("element_clicked", undefined)).toEqual({});
  });
});

describe("ingest", () => {
  it("stores only allowed props of each reserved event", async () => {
    const result = await ingest([
      {
        kind: "track",
        name: "app_updated",
        props: { version: "2.0.0", build: "20", previousVersion: "1.9.0", previousBuild: "19", plan: "pro" },
      },
      { kind: "track", name: "app_installed", props: { version: " 2.0.0 ", build: "x".repeat(120), url: "https://x.invalid" } },
      { kind: "track", name: "app_opened", props: { fromBackground: true, screen: "Home" } },
      { kind: "track", name: "app_backgrounded", props: { plan: "pro" } },
      {
        kind: "track",
        name: "element_clicked",
        props: {
          tag: "button",
          name: "checkout",
          id: "buy@example.invalid",
          route: "/cart",
          text: "Pay now",
          href: "https://example.invalid/pay",
          value: "4242",
        },
      },
    ]);
    expect(result).toEqual({ accepted: 5, rejected: 0 });
    expect(stored("app_updated")).toEqual({ version: "2.0.0", build: "20", previousVersion: "1.9.0", previousBuild: "19" });
    expect(stored("app_installed")).toEqual({ version: "2.0.0", build: "x".repeat(100) });
    expect(stored("app_opened")).toEqual({ fromBackground: true });
    expect(stored("app_backgrounded")).toEqual({});
    // The id with an email is dropped, not stored as a masked value.
    expect(stored("element_clicked")).toEqual({ tag: "button", name: "checkout", route: "/cart" });
  });

  it("leaves screens and other track events untouched", async () => {
    await ingest([
      { kind: "screen", name: "app_opened", props: { from: "menu" } },
      { kind: "track", name: "button_clicked", props: { text: "Pay now", tag: "button" } },
    ]);
    const screen = db.prepare("SELECT props FROM events WHERE kind = 'screen'").get() as { props: string };
    expect(JSON.parse(screen.props)).toEqual({ from: "menu" });
    expect(stored("button_clicked")).toEqual({ text: "Pay now", tag: "button" });
  });
});

it("counts only properties discarded by reserved filters, including retries, without saving their contents", async () => {
  const events = [
    { id: "open1", kind: "track", name: "app_opened", props: { fromBackground: false, privateField: "secret-value" } },
    {
      id: "click1",
      kind: "track",
      name: "element_clicked",
      props: { tag: "a", route: "https://example.invalid", name: "x".repeat(110) },
    },
    { id: "campaign1", kind: "track", name: "campaign_open", props: { source: "store", extra: 1 } },
    { id: "campaign2", kind: "track", name: "campaign_open", props: { term: "no source" } },
    { id: "screen1", kind: "screen", name: "app_opened", props: { extra: 1 } },
    { id: "manual1", kind: "track", name: "manual", props: { extra: 1 } },
    { id: "invalid1", kind: "invalid", name: "app_opened", props: { extra: 1 } },
  ];
  for (let i = 0; i < 2; i++) expect(await ingest(events)).toEqual({ accepted: 6, rejected: 1 });
  const res = await app.request(`/api/apps/${created.id}/sdk-health`, { headers: { authorization: `Bearer ${ADMIN}` } });
  const rows = await res.json();
  expect(rows).toMatchObject([{ accepted: 12, rejected: 2, dropped_props: 8 }]);
  expect(JSON.stringify(rows)).not.toMatch(/privateField|secret-value/);
  expect(stored("app_opened")).toEqual({ fromBackground: false });
});
