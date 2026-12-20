// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";
import type { SessionTimelineData, UserSessions } from "../src/tabs/Sessions.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const appInfo = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} };

const page = (over: Partial<SessionTimelineData> = {}): SessionTimelineData => ({
  userKey: "u1",
  sessionId: "s1",
  session: null,
  window: { from: T0, to: T0 + 65_000 },
  counts: { total: 3, track: 1, screen: 1, error: 0, crash: 0, perf: 0, feedback: 1 },
  detachedCrashes: 1,
  items: [
    { key: "e:1", ts: T0, kind: "screen", title: "Home", detail: null, ref: null },
    { key: "e:2", ts: T0 + 1000, kind: "track", title: "add_to_cart", detail: '{"sku":"a"}', ref: null },
  ],
  next: { ts: T0 + 1000, key: "e:2" },
  ...over,
});

const stub = (routes: Record<string, unknown>) => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    paths.push(path);
    const match = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => path.includes(k));
    return Response.json(match ? routes[match] : appInfo);
  });
  return paths;
};

it("shows one session chronologically, keeps detached crashes apart and pages forward", async () => {
  const paths = stub({
    "/users/u1/sessions/s1?afterTs": page({
      items: [{ key: "f:1", ts: T0 + 65_000, kind: "feedback", title: "bug: Cart is broken", detail: null, ref: "f1" }],
      next: null,
    }),
    "/users/u1/sessions/s1": page(),
  });
  render(<AppView appId="demo" tab="users" sub={["u1", "sessions", "s1"]} />);
  expect(await screen.findByText("add_to_cart")).toBeTruthy();
  expect(screen.getByText("Home")).toBeTruthy();
  // The user's whole timeline is not loaded while a session is open.
  expect(paths.some((p) => p.endsWith("/users/u1"))).toBe(false);
  expect(screen.getByRole("note").textContent).toContain("not placed in this session");
  expect(screen.getByText(/2 of 3, oldest first/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("bug: Cart is broken")).toBeTruthy();
  expect(paths.some((p) => p.includes("afterTs=" + (T0 + 1000)) && p.includes("afterKey=e%3A2"))).toBe(true);
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(screen.getByText(/3 of 3/)).toBeTruthy();
});

it("links the user timeline and recent sessions to the session drill-down", async () => {
  const sessions: UserSessions = {
    userKey: "u1",
    sessions: [{ id: "s9", startedAt: T0, lastSeen: T0 + 30_000, items: 4, crashed: true, platform: "ios", appVersion: "1.0" }],
    truncated: false,
  };
  stub({
    "/users/u1/sessions": sessions,
    "/users/u1": {
      userKey: "u1",
      traits: {},
      summary: { sessions: 1, first_seen: T0, last_seen: T0, crashes: 0, platforms: "ios", versions: "1.0", ltv: 0 },
      subscriptions: [],
      timeline: [{ ts: T0, kind: "track", title: "add_to_cart", detail: null, session_id: "s1" }],
    },
  });
  render(<AppView appId="demo" tab="users" sub={["u1"]} />);
  expect(await screen.findByText("Recent sessions")).toBeTruthy();
  const link = (await screen.findAllByRole("link", { name: "Session" }))[0]!;
  expect(link.getAttribute("href")).toBe("#/apps/demo/users/u1/sessions/s1");
  fireEvent.click(await screen.findByText("Crashed"));
  expect(window.location.hash).toBe("#/apps/demo/users/u1/sessions/s9");
});
