// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AuditEntry, IssueFix } from "../src/api.ts";
import { describeEntry } from "../src/security/describe-entry.ts";
import { Fixes } from "../src/tabs/errors/Fixes.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PR = "https://example.invalid/shop/checkout/pull/412";
const COMMIT = "1260a06".padEnd(40, "0");
const NOTHING: IssueFix = {
  ...{ fixId: "pr-412", revision: 1, createdAt: 1, updatedAt: Date.UTC(2026, 11, 28, 12) },
  reported: {
    ...{ affectedCommit: null, repository: null, reproduction: null, regression: null, pullRequestUrl: null },
    ...{ fixCommit: null, ci: null, declaredReleases: null, declaredDeployments: null },
  },
  checked: { affectedCommit: "unknown", fixCommit: "unknown", reproduction: "unknown", regression: "unknown", ci: "unknown" },
  contains: { releases: [], deployments: [], more: false },
};
const said = <T,>(value: T) => ({ value, reportedAt: 1 });
const show = (answer: () => Response) => {
  // The verdict has its own test.
  vi.stubGlobal("fetch", async (url: string) => (String(url).endsWith("/verification") ? new Promise(() => {}) : answer()));
  return render(<Fixes appId="demo" issueId="i1" />);
};
const showFixes = (...fixes: IssueFix[]) => show(() => Response.json({ issueId: "i1", fixes }));
const fact = (label: string, index = 0) => screen.getAllByText(label)[index]?.nextElementSibling?.textContent;

it("keeps what was reported apart from what Pulso checked, with safe links", async () => {
  const deployment = { commitSha: COMMIT, releaseId: "r2", environment: "production", platforms: ["ios"], registeredAt: 1 };
  showFixes({
    ...NOTHING,
    reported: {
      ...NOTHING.reported,
      pullRequestUrl: said(PR),
      fixCommit: said(COMMIT),
      regression: said({ proven: true, platform: "ios" }),
      ci: said({ status: "passed" as const, commitSha: COMMIT, url: "javascript:alert(1)" }),
    },
    checked: { ...NOTHING.checked, fixCommit: "registered", regression: "other_commit", ci: "same_commit" },
    contains: {
      releases: [{ releaseId: "r2", basis: "commit", registered: true, commitSha: COMMIT, registeredAt: 1 }],
      deployments: [
        { ...deployment, deploymentId: "prod/2", basis: "commit", registered: true },
        { ...deployment, deploymentId: "prod-9", basis: "declared", registered: false, environment: null, platforms: [] },
      ],
      more: true,
    },
  });
  const attempt = within(await screen.findByRole("article", { name: "Attempt pr-412" }));
  for (const name of ["Reported, not verified by Pulso", "Checked by Pulso", "Deployments with the fix"])
    expect(attempt.getByRole("heading", { level: 4, name })).toBeTruthy();
  const link = attempt.getByRole("link", { name: `${PR} (opens in a new tab)` });
  expect([link.getAttribute("href"), link.getAttribute("rel")]).toEqual([PR, "noopener noreferrer"]);
  // What is not https is text, not a link.
  expect(attempt.queryByRole("link", { name: /javascript/ })).toBeNull();
  expect(fact("Regression test")).toContain("Fails without the fix, passes with it");
  expect(fact("Regression test", 1)).toBe("On another commit");
  expect(fact("Fix commit", 1)).toBe("In the release registry");
  expect(attempt.getByLabelText(COMMIT)).toBeTruthy();

  expect(attempt.getByRole("link", { name: "prod/2" }).getAttribute("href")).toBe("/api/apps/demo/deployments/prod%2F2");
  expect(attempt.queryByRole("link", { name: "prod-9" })).toBeNull();
  expect(attempt.getByText("Declared, not in the registry")).toBeTruthy();
  expect(attempt.getByText("There are more in the registry.")).toBeTruthy();
});

it("says that nothing is known instead of guessing", async () => {
  showFixes(NOTHING);
  expect(await screen.findByText(/a later one may have the fix/)).toBeTruthy();
  expect(fact("Pull request")).toBe("Not reported");
  expect(fact("Fix commit", 1)).toBe("Unknown");
});

it("explains how to link the first one, and lets people retry", async () => {
  const view = showFixes();
  expect(await screen.findByText(/Nobody linked a fix yet/)).toBeTruthy();
  view.unmount();

  let isDown = true;
  show(() => (isDown ? Response.json({ error: "down" }, { status: 500 }) : Response.json({ issueId: "i1", fixes: [NOTHING] })));
  expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
  isDown = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "pr-412" })).toBeTruthy();
});

it("reads as a sentence in the activity log", () => {
  const entry = (action: string, details: object) => ({ action, target: "i1", appId: "demo", details }) as unknown as AuditEntry;
  const read = (action: string, details: object) => describeEntry(entry(action, details), () => "Demo");
  expect(read("issue.fix.report", { fixId: "pr-412", reported: ["ci", "fixCommit"] })).toBe(
    "Reported on a fix of issue i1, pr-412: ci, fixCommit",
  );
  expect(read("issue.fix.delete", { fixId: "pr-412" })).toBe("Deleted the fix attempt pr-412 of issue i1");
});
