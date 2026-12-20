// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
// A static import loads the locale under happy-dom before any other test file needs it.
import { FunnelsTab } from "../src/tabs/Funnels.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const step = (name: string, users: number, conversion: number) => ({
  name,
  users,
  conversion,
  stepConversion: conversion,
  medianSecFromPrev: null,
});

/** Stubs the API and records every POST body by path. */
const stubApi = () => {
  const posts: Record<string, unknown> = {};
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://x").pathname;
    if (init?.method === "POST") posts[path] = JSON.parse(String(init.body));
    if (path.endsWith("/events")) return Response.json({ track: [{ name: "paywall" }, { name: "buy" }], screen: [] });
    if (path.includes("/events/")) return Response.json({ name: "paywall", daily: [], props: ["plan"], values: [] });
    if (path.endsWith("/funnel")) return Response.json([step("paywall", 10, 1), step("buy", 4, 0.4)]);
    if (path.endsWith("/funnel/breakdown"))
      return Response.json({
        by: "platform",
        omitted: 0,
        segments: [
          { value: "ios", users: 6, steps: [step("paywall", 6, 1), step("buy", 3, 0.5)] },
          { value: "unknown", users: 4, steps: [step("paywall", 4, 1), step("buy", 1, 0.25)] },
        ],
      });
    if (path.endsWith("/paths"))
      return Response.json({
        event: "paywall",
        direction: "forward",
        depth: 2,
        sessions: 8,
        sampled: true,
        nodes: [
          { id: 0, parent: null, depth: 0, type: "event", name: "paywall", sessions: 8, share: 1 },
          { id: 1, parent: 0, depth: 1, type: "event", name: "buy", sessions: 5, share: 0.625 },
          { id: 2, parent: 0, depth: 1, type: "end", name: null, sessions: 3, share: 0.375 },
          { id: 3, parent: 1, depth: 2, type: "other", name: null, sessions: 5, share: 0.625 },
        ],
      });
    return Response.json({});
  });
  return posts;
};

it("sends open funnels with step filters and shows the breakdown", async () => {
  localStorage.setItem(
    "pulso:funnel:app_1",
    JSON.stringify({
      steps: ["paywall", "buy"],
      windowHours: 24,
      mode: "open",
      breakdown: "platform",
      where: [[{ property: "plan", op: "eq", value: "pro" }], []],
    }),
  );
  const posts = stubApi();
  render(<FunnelsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  const table = await screen.findByTestId("funnel-breakdown");
  expect(posts["/api/apps/app_1/funnel"]).toEqual({
    steps: [{ event: "paywall", where: [{ property: "plan", op: "eq", value: "pro" }] }, "buy"],
    days: 30,
    windowHours: 24,
    mode: "open",
  });
  expect(posts["/api/apps/app_1/funnel/breakdown"]).toMatchObject({ by: "platform", mode: "open" });
  expect(within(table).getByText("Conversion by platform")).toBeTruthy();
  expect(within(table).getByText("Unknown")).toBeTruthy();
  expect(within(table).getByText("25.0%")).toBeTruthy();

  // A filter without a value blocks the calculation until it is complete.
  fireEvent.change(screen.getByLabelText("Step 1 · value 1"), { target: { value: "" } });
  expect((screen.getByText("Calculate") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Step 1 · operator 1"), { target: { value: "exists" } });
  expect((screen.getByText("Calculate") as HTMLButtonElement).disabled).toBe(false);
});

it("explores paths after an event in Spanish", async () => {
  localStorage.setItem("pulso:language", "es");
  localStorage.setItem(
    "pulso:paths:app_1",
    JSON.stringify({ event: "paywall", direction: "forward", depth: 2, branches: 5, kind: "all", where: [] }),
  );
  const posts = stubApi();
  // Re-import so the Spanish locale applies.
  vi.resetModules();
  const { FunnelsTab: SpanishFunnels } = await import("../src/tabs/Funnels.tsx");
  render(<SpanishFunnels app={app} days={7} sub={[]} reloadApp={() => {}} />);
  const card = await screen.findByTestId("paths");
  expect(await within(card).findByText("Fin de la sesión")).toBeTruthy();
  expect(within(card).getByText("Otros eventos")).toBeTruthy();
  expect(within(card).getByText(/5\.000 sesiones más recientes/)).toBeTruthy();
  expect(posts["/api/apps/app_1/paths"]).toEqual({
    event: "paywall",
    direction: "forward",
    depth: 2,
    branches: 5,
    kind: "all",
    where: [],
    days: 7,
  });
  // Load the English modules again while the DOM exists, so test files without one can still import the locale.
  localStorage.clear();
  vi.resetModules();
  await import("../src/tabs/Funnels.tsx");
});
