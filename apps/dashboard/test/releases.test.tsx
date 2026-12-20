// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";
import type { Release, ReleaseHealth } from "../src/tabs/Releases.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const release = (version: string, over: Partial<Release> = {}): Release => ({
  version,
  firstSeen: 0,
  lastSeen: 0,
  sessions: 100,
  users: 90,
  crashedSessions: 1,
  crashedUsers: 1,
  crashFreeSessions: 0.99,
  crashFreeUsers: 0.989,
  adoption: 0.5,
  latestUsers: 45,
  errors: 3,
  fatal: { linked: 1, unlinked: 0, unlinkedUsers: 0 },
  newIssues: 0,
  buyers: { users: 10, affected: 0 },
  comparison: { baseline: null, verdict: "baseline", sessionsDelta: null, usersDelta: null },
  ...over,
});

const health = (platforms: ReleaseHealth["platforms"]): ReleaseHealth => ({
  thresholds: { minSessions: 30, minDrop: 0.005 },
  coverage: {
    sessions: 200,
    versionedSessions: 190,
    versionCoverage: 0.95,
    fatalReports: 16,
    linkedFatal: 12,
    unlinkedFatal: 4,
    unlinkedFatalUsers: 3,
    fatalLinkage: 0.75,
  },
  buyers: { affected: 5 },
  platforms,
});

const show = async (data: ReleaseHealth) => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(String(url));
    return String(url).includes("/release-health")
      ? Response.json(data)
      : Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} });
  });
  render(<AppView appId="demo" tab="releases" sub={[]} />);
  return paths;
};

it("compares versions per platform and calls out regressions with buyer impact", async () => {
  const paths = await show(
    health([
      {
        platform: "ios",
        sessions: 200,
        users: 90,
        unlinkedFatal: 4,
        regressions: 1,
        releases: [
          release("2.4.0", {
            crashFreeSessions: 0.972,
            fatal: { linked: 11, unlinked: 4, unlinkedUsers: 3 },
            newIssues: 3,
            buyers: { users: 40, affected: 5 },
            comparison: { baseline: "2.3.0", verdict: "regressed", sessionsDelta: -0.026, usersDelta: -0.02 },
          }),
          release("2.3.0"),
        ],
      },
      {
        platform: "android",
        sessions: 10,
        users: 8,
        unlinkedFatal: 0,
        regressions: 0,
        releases: [
          release("unknown", { comparison: { baseline: null, verdict: "insufficient", sessionsDelta: null, usersDelta: null } }),
        ],
      },
    ]),
  );
  const ios = await screen.findByRole("region", { name: "ios" });
  const rows = within(ios).getAllByRole("row");
  expect(rows).toHaveLength(3);
  expect(rows[1]?.textContent).toContain("2.4.0");
  expect(rows[1]?.textContent).toContain("Regressed");
  expect(rows[1]?.textContent).toContain("−2.6 pp");
  expect(rows[1]?.textContent).toContain("4 (3 users)");
  expect(rows[1]?.textContent).toContain("5 / 40");
  expect(within(screen.getByRole("region", { name: "android" })).getByText("Not enough data")).toBeTruthy();
  const notice = screen.getByRole("status", { name: "Regressions" });
  expect(notice.textContent).toContain("ios 2.4.0");
  expect(notice.textContent).toContain("5 buyers affected");
  expect(screen.getByText("Unlinked fatal reports").parentElement?.textContent).toContain("not in crash-free rates");
  expect(paths.some((p) => p.endsWith("/api/apps/demo/release-health?days=30"))).toBe(true);
});

it("explains how to get releases when there is no data", async () => {
  await show(health([]));
  expect(await screen.findByText(/Releases appear once the SDK sends an app version/)).toBeTruthy();
});
