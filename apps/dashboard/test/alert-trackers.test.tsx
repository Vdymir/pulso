// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AlertDestination, AlertsState, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { blank } from "../src/tabs/alerts/rules.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const admin: Principal = {
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "admin",
  permissions: ["read", "write", "sourcemaps", "manage", "admin"],
  appIds: null,
};
const github: AlertDestination = { id: "github", name: "Shop repo", type: "github" };
const slack: AlertDestination = { id: "slack", name: "Slack #alerts", type: "slack" };

const open = async (destinations: AlertDestination[]) => {
  const state: AlertsState = { destinations, rules: [], deliveries: [], digests: [] };
  const app = {
    id: "app_1",
    name: "Demo",
    publicKey: "pk_demo",
    createdAt: 0,
    revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
  };
  vi.stubGlobal("fetch", async (url: string) => Response.json(String(url).includes("/alerts") ? state : app));
  render(
    <AccessProvider principal={admin}>
      <AppView appId="app_1" tab="alerts" sub={[]} />
    </AccessProvider>,
  );
  const button = await screen.findByRole("button", { name: "New rule" });
  await act(async () => {
    fireEvent.click(button);
  });
  return screen.getByRole("form", { name: "New alert rule" });
};

it("offers issue trackers only for rules about issues, and says why", async () => {
  const form = await open([github, slack]);
  const kind = (value: string) =>
    fireEvent.change(within(form).getByRole("combobox", { name: /Notify on/ }), { target: { value } });
  const why = /GitHub Issues and Jira only take/;
  const repo = () => within(form).queryByRole<HTMLInputElement>("checkbox", { name: /Shop repo/ });
  fireEvent.click(repo() as HTMLInputElement);
  expect(repo()?.checked).toBe(true);
  expect(within(form).queryByText(why)).toBeNull();

  kind("crash_free");
  expect(repo()).toBeNull();
  expect(within(form).getByText(why)).toBeTruthy();
  // It does not stay chosen out of sight.
  kind("regression");
  expect(repo()?.checked).toBe(false);
});

it("says that a test opens a ticket, and leaves trackers out of digests", async () => {
  await open([github]);
  expect(screen.getByRole("button", { name: "Open test ticket in Shop repo" })).toBeTruthy();
  expect(screen.getByText(/Digests need a destination/)).toBeTruthy();
});

it("chooses the only destination there is when it takes the rule", () => {
  expect(blank([github], ["errors"]).destinations).toEqual(["github"]);
  expect(blank([github], ["analytics"])).toMatchObject({ kind: "metric", destinations: [] });
});
