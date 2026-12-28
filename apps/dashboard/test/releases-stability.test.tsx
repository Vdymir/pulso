// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppInfo } from "../src/api.ts";
import "../src/AppView.tsx";
import { type Release, type ReleaseHealth, ReleasesTab } from "../src/tabs/Releases.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} } as AppInfo;
const release = (version: string, over: Partial<Release> = {}): Release => ({
  version,
  firstSeen: Date.now() - 86_400_000,
  lastSeen: Date.now(),
  sessions: 100,
  users: 90,
  crashedSessions: 0,
  crashedUsers: 0,
  crashFreeSessions: 1,
  crashFreeUsers: 1,
  adoption: 0.5,
  latestUsers: 45,
  errors: 0,
  fatal: { linked: 0, unlinked: 0, unlinkedUsers: 0 },
  newIssues: 0,
  buyers: { users: 10, affected: 0 },
  comparison: { baseline: null, verdict: "baseline", sessionsDelta: null, usersDelta: null },
  ...over,
});
const health = (releases: Release[]): ReleaseHealth => ({
  thresholds: { minSessions: 30, minDrop: 0.005 },
  coverage: {
    sessions: 200,
    versionedSessions: 200,
    versionCoverage: 1,
    fatalReports: 0,
    linkedFatal: 0,
    unlinkedFatal: 0,
    unlinkedFatalUsers: 0,
    fatalLinkage: null,
  },
  buyers: { affected: 0 },
  platforms: [{ platform: "ios", sessions: 200, users: 90, unlinkedFatal: 0, regressions: 0, releases }],
});

const show = (data: ReleaseHealth, overview: unknown) => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/release-health")) return Response.json(data);
    if (url.includes("/overview") && overview) return Response.json(overview);
    return Response.json({ message: "Not available" }, { status: 500 });
  });
  render(<ReleasesTab app={app} days={2} sub={[]} reloadApp={() => {}} />);
};

it("draws crash-free and crashed sessions of every platform", async () => {
  show(health([release("2.0.0")]), {
    daily: [
      { day: "2026-12-20", users: 1, sessions: 60, crashed: 6 },
      { day: "2026-12-21", users: 1, sessions: 40, crashed: 0 },
    ],
  });
  await screen.findByRole("img", { name: /Crash-free and crashed sessions per day/ });
  const section = screen.getByRole("heading", { name: "Stability per day" }).closest("section") as HTMLElement;
  expect(section.textContent).toContain("94.0%");
  expect(section.textContent).toContain("of 100 sessions");
});

it("leaves the chart out when it cannot be loaded, and keeps the releases", async () => {
  show(health([release("2.0.0")]), null);
  expect(within(await screen.findByRole("region", { name: "ios" })).getByText("2.0.0")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Stability per day" })).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("only gives unlinked reports a column when there are any, and shows ten releases first", async () => {
  show(health(Array.from({ length: 12 }, (_, i) => release(`1.${i}.0`))), null);
  const ios = within(await screen.findByRole("region", { name: "ios" }));
  expect(ios.queryByRole("columnheader", { name: "Unlinked fatal" })).toBeNull();
  expect(ios.getAllByRole("row")).toHaveLength(11);
  expect(ios.getByRole("button", { name: "Show 2 more" })).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});
