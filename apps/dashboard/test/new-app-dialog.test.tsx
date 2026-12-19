// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal } from "../src/api.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const portfolio = { apps: [], totals: { netRevenue: 0, mrr: 0, activeUsers: 0, activeSubscriptions: 0 } };
const created = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  revenueCat: { webhookUrl: "https://example.invalid/webhook", authorizationHeader: "Bearer demo" },
};

const owner: Principal = {
  kind: "owner",
  id: "owner",
  name: "Owner",
  role: "owner",
  permissions: ["read", "write", "sourcemaps", "manage", "admin"],
  appIds: null,
};

const setup = async () => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    Response.json(String(url).startsWith("/api/apps") && init?.method === "POST" ? created : portfolio),
  );
  const { Portfolio } = await import("../src/Portfolio.tsx");
  const { AccessProvider } = await import("../src/session.tsx");
  render(
    <AccessProvider principal={owner}>
      <Portfolio />
    </AccessProvider>,
  );
  const opener = screen.getByRole("button", { name: "New app" });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "New app" }) };
};

it("focuses the name field and keeps Tab inside the dialog", async () => {
  const { dialog } = await setup();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  const input = screen.getByRole("textbox", { name: "App name" });
  expect(document.activeElement).toBe(input);

  const cancel = screen.getByRole("button", { name: "Cancel" });
  cancel.focus();
  fireEvent.keyDown(cancel, { key: "Tab" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(cancel);
});

it("returns focus to the New app button on Escape and on Cancel", async () => {
  const { opener } = await setup();
  fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("stays a labelled dialog with focus inside after creating the app", async () => {
  const { opener } = await setup();
  fireEvent.change(screen.getByRole("textbox", { name: "App name" }), { target: { value: "Demo" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
  });
  const dialog = await screen.findByRole("dialog", { name: "“Demo” created" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(screen.getByText("pk_demo")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(opener);
  // Reopening starts a fresh form instead of showing the last result.
  fireEvent.click(opener);
  expect(screen.getByRole("dialog", { name: "New app" })).toBeTruthy();
});
