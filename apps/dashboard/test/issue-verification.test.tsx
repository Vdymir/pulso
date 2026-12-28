// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AuditEntry, FixGroup, FixVerification, PlatformVerdict, Principal } from "../src/api.ts";
import { describeEntry } from "../src/security/describe-entry.ts";
import { AccessProvider } from "../src/session.tsx";
import { Verification } from "../src/tabs/errors/Verification.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const at = Date.UTC(2026, 11, 28, 12);
const group = (days: number, errorDays: number): FixGroup => ({
  ...{ from: at, to: at, people: 200, days, errorDays },
  rate: { value: errorDays / days, low: 0, high: 0.12 },
});
const VERIFIED: PlatformVerdict = {
  ...{ platform: "ios", state: "verified", basis: "commit", reasons: [], blockers: [], firstSeen: at, errorsWithFix: 0 },
  ...{ verifiedAt: at, regressedAt: null, exposure: "flow", flowProblem: null, neededDays: null, incidents: [] },
  plan: { check: 41, checks: 56, readUntil: at, nextAt: at, over: false },
  flow: { kind: "screen", name: "Checkout", source: "found", precedes: 1 },
  ...{ before: group(2800, 280), withFix: group(2000, 0), meanwhile: null },
  expected: { value: 200, low: 165.4, high: 240.9 },
  code: [
    {
      ...{ kind: "fix", appVersion: "2.4.1", buildNumber: "242", updateId: null, releaseId: null, deploymentId: null },
      ...{ sessions: 2000, errors: 0, lastError: null },
    },
  ],
};
const ANSWER: FixVerification = {
  ...{ issueId: "i1", fixId: "pr-412", platforms: [VERIFIED], successors: [], pendingSuccessors: 0, errorsWithoutPlatform: 0 },
  settings: { evaluationDays: 14, minUsers: 200, minHours: 24, minCoverage: 0.9 },
  review: { revision: 3, flows: [], dismissed: ["old"] },
};
const show = (answer: Partial<FixVerification> | (() => Response), isNewest = true, canWrite = true) => {
  const sent: { method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    return typeof answer === "function" ? answer() : Response.json({ ...ANSWER, ...answer });
  });
  render(
    <AccessProvider principal={{ permissions: canWrite ? ["read", "write"] : ["read"] } as unknown as Principal}>
      <Verification appId="demo" issueId="i1" fixId="pr-412" isNewest={isNewest} />
    </AccessProvider>,
  );
  return sent;
};
const platform = (over: Partial<PlatformVerdict>) => ({ platforms: [{ ...VERIFIED, ...over }] });

it("explains a verdict with its sample, and never as the cause", async () => {
  show({});
  const ios = within(await screen.findByRole("region", { name: "iOS" }));
  expect(ios.getByText("Verified")).toBeTruthy();
  expect(
    ios.getByText(/those 2,000 days of use would have had about 200 with the error \(165 to 241\). They had 0/),
  ).toBeTruthy();
  expect(ios.getByText(/Screen “Checkout”, found by Pulso. It comes before 100(\.0)?% of the earlier errors/)).toBeTruthy();
  expect(ios.getByText(/41 of 56/)).toBeTruthy();
  const rows = ios.getAllByRole("row").map((row) => row.textContent);
  expect(rows.some((text) => text?.includes("Before the fix") && text.includes("2,800"))).toBe(true);
  expect(screen.getByText(/not its cause/)).toBeTruthy();
});

it("says what is missing in every case, and never shows a weak verdict as a strong one", async () => {
  const cases: [Partial<PlatformVerdict>, string, RegExp[]][] = [
    [
      { state: "not_observed", reasons: ["no_deployment"], withFix: null, before: null, expected: null },
      "Not seen running",
      [/No deployment with the fix is known/],
    ],
    [
      { state: "insufficient", reasons: ["little_exposure", "period_over"], neededDays: 3100 },
      "Not enough data",
      [/that proves nothing yet/, /about 3,100 days of use/, /14 days of checks ended/],
    ],
    [
      { state: "insufficient", reasons: ["few_people"], errorsWithFix: 1 },
      "Not enough data",
      [/already happened with the fix: 1 error\./],
    ],
    [
      {
        state: "improved",
        basis: "declared",
        blockers: ["declared_only", "general_exposure"],
        exposure: "general",
        flow: null,
        flowProblem: "errors_without_person",
      },
      "Better, not verified",
      [/Only somebody's word/, /not who reached the place/, /do not say whose they are/],
    ],
    [{ state: "persists", errorsWithFix: 200 }, "It still happens", [/200 errors/]],
    [{ state: "regressed", regressedAt: at, errorsWithFix: 1 }, "It came back", [/happened again in code with the fix/]],
    [{ state: "newer" as never, reasons: ["a_new_reason"] }, "newer", [/a_new_reason/]],
  ];
  for (const [over, label, texts] of cases) {
    show(platform(over));
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByText("Verified")).toBeNull();
    for (const text of texts) expect([label, screen.getAllByText(text).length > 0]).toEqual([label, true]);
    cleanup();
  }
});

it("lets people correct the flow and dismiss a possible successor, with the revision that they read", async () => {
  const successor = {
    ...{ issueId: "n1", type: "TypeError", message: "<b>Cannot read total</b>", culprit: null, platforms: ["ios"] },
    ...{ matches: ["type" as const, "location" as const], firstSeen: at, errors: 4, dismissed: false },
  };
  const sent = show({ successors: [successor], pendingSuccessors: 3 });
  expect((await screen.findByRole("link", { name: "TypeError" })).getAttribute("href")).toBe("#/apps/demo/errors/n1");
  // The text of a device is text.
  expect(screen.getByText("<b>Cannot read total</b>")).toBeTruthy();
  expect(screen.getByText(/same type, same place · 4 errors/)).toBeTruthy();
  expect(screen.getByText("There are 2 more.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /It is another problem/ }));
  await waitFor(() => expect(sent.filter((x) => x.method === "PATCH")).toHaveLength(1));
  expect(sent.find((x) => x.method === "PATCH")!.body).toEqual({ revision: 3, dismissed: ["old", "n1"] });

  await waitFor(() => expect(sent.filter((x) => x.method === "GET")).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: /Change what comes before the error/ }));
  const form = within(screen.getByRole("form", { name: /What people do before the error on iOS/ }));
  fireEvent.change(form.getByLabelText("Kind"), { target: { value: "event" } });
  fireEvent.change(form.getByLabelText("Exact name"), { target: { value: " pay_tapped " } });
  fireEvent.click(form.getByRole("button", { name: "Save flow" }));
  await waitFor(() => expect(sent.filter((x) => x.method === "PATCH")).toHaveLength(2));
  expect(sent.findLast((x) => x.method === "PATCH")!.body).toEqual({
    revision: 3,
    flows: [{ platform: "ios", kind: "event", name: "pay_tapped" }],
  });
});

it("does not offer changes to somebody who can only read", async () => {
  show({}, true, false);
  expect(await screen.findByText("Verified")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Change what comes before/ })).toBeNull();
});

it("only reads the older attempts when somebody asks, and can be tried again", async () => {
  let isDown = true;
  const sent = show(() => (isDown ? Response.json({ error: "down" }, { status: 500 }) : Response.json(ANSWER)), false);
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /Check it with later telemetry/ }));
  expect(await screen.findByText(/verdict could not be loaded/)).toBeTruthy();
  isDown = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry the verdict" }));
  expect(await screen.findByText("Verified")).toBeTruthy();
});

it("reads as a sentence in the activity log", () => {
  const entry = {
    action: "issue.fix.review",
    target: "i1",
    appId: "demo",
    details: { fixId: "pr-412" },
  } as unknown as AuditEntry;
  expect(describeEntry(entry, () => "Demo")).toBe("Corrected the check of the fix pr-412 of issue i1");
});
