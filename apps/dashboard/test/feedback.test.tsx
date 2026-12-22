// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { FeedbackItem, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { deviceText } from "../src/tabs/Feedback.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};
const item = (id: string, next: Partial<FeedbackItem> = {}): FeedbackItem => ({
  id,
  kind: "bug",
  message: `Message ${id}`,
  email: null,
  has_screenshot: 0,
  user_key: "user_1",
  session_id: null,
  platform: "ios",
  app_version: "2.1.0",
  metadata: null,
  status: "new",
  created_at: 1,
  ...next,
});
const items = [
  item("a", { metadata: { recentErrors: [{ type: "TypeError", message: "x is undefined", ts: 1 }, { kind: "error" }] } }),
  item("b", { kind: "idea" }),
];

const open = async ({ wide, write, patch }: { wide: boolean; write: boolean; patch?: () => Response }) => {
  const calls: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") && wide,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("?")[0] ?? "";
    const method = init.method ?? "GET";
    calls.push({ method, path, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    if (method === "PATCH") return patch?.() ?? Response.json({ ok: true });
    if (path === "/api/apps/app_1") return Response.json(app);
    if (path === "/api/apps/app_1/feedback") return Response.json(items);
    return Response.json({ error: "not found" }, { status: 404 });
  });
  const who: Principal = {
    kind: "member",
    id: "self",
    name: "Self",
    email: "self@example.invalid",
    role: write ? "editor" : "viewer",
    permissions: write ? ["read", "write"] : ["read"],
    appIds: null,
  };
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="feedback" sub={[]} />
    </AccessProvider>,
  );
  await screen.findByRole("button", { name: /Message b/ });
  return calls;
};
const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("names the device from what each SDK sends", () => {
  expect(deviceText({ device: { model: "Pixel 9", manufacturer: "Google", os: "Android", osVersion: "16" } })).toBe(
    "Google Pixel 9 · Android 16",
  );
  expect(deviceText({ device: { model: "iPhone17,1" } })).toBe("iPhone17,1");
  expect(deviceText({ device: {} })).toBeNull();
  expect(deviceText(null)).toBeNull();
});

it("shows the first message beside the list and changes its status", async () => {
  const calls = await open({ wide: true, write: true });
  const message = screen.getByRole("article", { name: "Message" });
  expect(within(message).getByText("Message a")).toBeTruthy();
  expect(within(message).getByText("TypeError: x is undefined")).toBeTruthy();
  // An entry with another shape is not lost.
  expect(within(message).getByText(/"kind": "error"/)).toBeTruthy();
  await act(async () => {
    fireEvent.change(within(message).getByRole("combobox", { name: "Feedback status" }), { target: { value: "done" } });
  });
  expect(calls.find((c) => c.method === "PATCH")).toEqual({
    method: "PATCH",
    path: "/api/apps/app_1/feedback/a",
    body: { status: "done" },
  });
  await click(screen.getByRole("button", { name: /Message b/ }));
  expect(within(screen.getByRole("article", { name: "Message" })).getByText("Message b")).toBeTruthy();
});

it("opens a message in place on a phone, and says why a status did not change", async () => {
  await open({ wide: false, write: true, patch: () => Response.json({ error: "Database is busy" }, { status: 503 }) });
  expect(screen.queryByRole("article", { name: "Message" })).toBeNull();
  await click(screen.getByRole("button", { name: /Message b/ }));
  const message = screen.getByRole("article", { name: "Message" });
  await act(async () => {
    fireEvent.change(within(message).getByRole("combobox"), { target: { value: "planned" } });
  });
  expect(screen.getByRole("alert")).toBeTruthy();
  expect((within(message).getByRole("combobox") as HTMLSelectElement).value).toBe("new");
  await click(screen.getByRole("button", { expanded: true, name: /Feature request/ }));
  expect(screen.queryByRole("article", { name: "Message" })).toBeNull();
});

it("lets a viewer read messages without changing them", async () => {
  await open({ wide: true, write: false });
  expect(screen.queryByRole("combobox", { name: "Feedback status" })).toBeNull();
  expect(within(screen.getByRole("article", { name: "Message" })).getByText("New")).toBeTruthy();
});
