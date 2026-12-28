// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { AppInfo, OtaPolicies, OtaPolicy, OtaPolicyDecision, OtaUpdate, Principal } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { OtaTab } from "../src/tabs/Ota.tsx";

const NOW = Date.UTC(2026, 11, 28);
const update: OtaUpdate = {
  id: "next",
  channel: "production",
  platform: "ios",
  runtimeVersion: "1.0.0",
  createdAt: NOW,
  publishedAt: NOW,
  keyId: "main",
  message: "Next",
  rollbackOf: null,
  current: false,
  rollout: { status: "active", percentage: 25, revision: 2, startedAt: NOW, updatedAt: NOW },
};
const policy = (over: Partial<OtaPolicy> = {}): OtaPolicy => ({
  channel: "production",
  mode: "auto_pause",
  inEffect: true,
  revision: 1,
  approvedBy: "Ana",
  approvedAt: NOW,
  revokedBy: null,
  revokedAt: null,
  ...over,
});
const decision = (over: Partial<OtaPolicyDecision> = {}): OtaPolicyDecision => ({
  updateId: "next",
  channel: "production",
  platform: "ios",
  runtimeVersion: "1.0.0",
  outcome: "kept",
  recommendation: "observe",
  reasons: ["not_recommended"],
  facts: {},
  check: 3,
  decidedAt: NOW,
  ...over,
});

let policies: OtaPolicies;
let decisions: OtaPolicyDecision[];
let onWrite: (method: string, body: unknown) => Response;
let writes: { method: string; path: string; body: unknown }[];
const setUp = (automation: string, ...own: OtaPolicy[]) => {
  const { id: updateId, channel, platform, runtimeVersion } = update;
  policies = {
    settingsId: "0123456789abcdef",
    metrics: ["crashes", "startup"],
    policies: own,
    rollouts: [{ updateId, channel, platform, runtimeVersion, status: "active", percentage: 25, automation, nextCheckAt: NOW }],
  };
};
beforeEach(() => {
  setUp("manual");
  decisions = [];
  writes = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async (permissions: Principal["permissions"]) => {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const { pathname } = new URL(path, "http://localhost");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const body = init.body ? JSON.parse(init.body as string) : undefined;
      writes.push({ method, path: pathname, body });
      return onWrite(method, body);
    }
    if (pathname.endsWith("/policies")) return Response.json(policies);
    if (pathname.endsWith("/decisions")) return Response.json({ decisions });
    if (pathname.endsWith("/ota/active")) return Response.json({ updates: [], rollouts: [update] });
    if (pathname.endsWith("/ota/adoption")) return Response.json({ platforms: [] });
    if (pathname.endsWith("/ota/updates")) return Response.json({ updates: [update], next: null });
    return Response.json({ enabled: true, manifestUrl: "", certificates: [], stored: { assets: 0, bytes: 0 } });
  });
  render(
    <AccessProvider principal={{ permissions } as Principal}>
      <OtaTab app={{ id: "app_1" } as AppInfo} days={30} sub={[]} reloadApp={() => {}} />
    </AccessProvider>,
  );
  return within((await screen.findByRole("heading", { name: "Automatic pauses" })).closest("section")!);
};

it("is manual by default, and says exactly what approving it allows", async () => {
  onWrite = () => {
    setUp("armed", policy());
    return Response.json(policy());
  };
  const section = await open(["read", "ota", "manage"]);
  expect(section.getByText("Manual")).toBeTruthy();
  expect(section.getByText("Only you can pause it")).toBeTruthy();
  fireEvent.click(section.getByRole("button", { name: /^Allow automatic pauses.*production$/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Allow automatic pauses in production" }));
  expect(dialog.getByText("People with a crash, App start")).toBeTruthy();
  expect(dialog.getByText(/never publishes, raises a percentage, cancels or rolls back/)).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Approve automatic pauses" }));
  expect(await section.findByText("Pulso may pause it")).toBeTruthy();
  expect(section.getByText(/Ana approved it on/)).toBeTruthy();
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/apps/app_1/ota/policies/production",
      body: { mode: "auto_pause", revision: 0, settingsId: "0123456789abcdef" },
    },
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the dialog open when the thresholds changed meanwhile", async () => {
  onWrite = () => Response.json({ error: "The thresholds changed" }, { status: 409 });
  const section = await open(["read", "manage"]);
  fireEvent.click(section.getByRole("button", { name: /Allow automatic pauses/ }));
  fireEvent.click(screen.getByRole("button", { name: "Approve automatic pauses" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The thresholds changed");
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("lets whoever publishes revoke it, but not approve it", async () => {
  setUp("armed", policy());
  onWrite = () => {
    setUp("manual", policy({ mode: "manual", inEffect: false, revision: 2, revokedBy: "Luis", revokedAt: NOW }));
    return Response.json(policies.policies[0]);
  };
  const section = await open(["read", "ota"]);
  fireEvent.click(section.getByRole("button", { name: /^Revoke.*production$/ }));
  expect(await section.findByText(/Luis revoked it on/)).toBeTruthy();
  expect(writes).toEqual([{ method: "DELETE", path: "/api/apps/app_1/ota/policies/production", body: undefined }]);
  expect(section.queryByRole("button")).toBeNull();
});

it("warns that an approval stopped counting", async () => {
  setUp("needs_approval", policy({ inEffect: false }));
  const section = await open(["read"]);
  expect(section.getByText("Needs a new approval")).toBeTruthy();
  expect(section.getByText(/Pulso pauses nothing meanwhile/)).toBeTruthy();
  expect(section.getByText("Waiting for a new approval")).toBeTruthy();
  expect(section.queryByRole("button")).toBeNull();
});

it("explains each decision with its figure or with what held it back", async () => {
  const facts = { metric: "crashes", unit: "share", candidate: 0.05, baseline: 0.01, item: null, percentile: null };
  decisions = [
    decision({ outcome: "paused", recommendation: "consider_rollback", reasons: ["regression"], facts }),
    decision({ recommendation: "pause", reasons: ["external_incident", "something_new"] }),
    decision(),
  ];
  const section = await open(["read"]);
  expect(await section.findByText("Paused by Pulso. People with a crash: 5.00% against 1.00%")).toBeTruthy();
  expect(section.getByText("Left as it was (Pause): an incident outside the app may explain it, something_new")).toBeTruthy();
  expect(section.getByText(/Left as it was \(Observe\): there is no proven regression/)).toBeTruthy();
});
