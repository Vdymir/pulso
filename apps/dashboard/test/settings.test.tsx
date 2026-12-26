// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const principal = (permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "admin",
  permissions,
  appIds: null,
});
const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: true },
};

const setup = async (permissions: Principal["permissions"], change: () => Response = () => Response.json(app)) => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method !== "GET") {
      calls.push(`${method} ${url} ${typeof init.body === "string" ? init.body : ""}`.trim());
      return change();
    }
    return url === "/api/apps/app_1" ? Response.json(app) : Response.json({ error: "not found" }, { status: 404 });
  });
  render(
    <AccessProvider principal={principal(permissions)}>
      <AppView appId="app_1" tab="settings" sub={[]} />
    </AccessProvider>,
  );
  await screen.findByRole("tablist", { name: "Platform" });
  return calls;
};
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));

it("shows how to install every SDK with the key of the app", async () => {
  await setup(["read"]);
  const packages = {
    "Web and Node": "@vdymirlabs/pulso",
    "React Native, Expo": "AsyncStorage",
    Swift: "import Pulso",
    "Kotlin (Android)": "dev.pulso:pulso-kotlin:",
    Flutter: "package:pulso_sdk/pulso_sdk.dart",
    "Kotlin Multiplatform": "dev.pulso:pulso-multiplatform:",
  };
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(Object.keys(packages));
  for (const [name, text] of Object.entries(packages)) {
    await click(screen.getByRole("tab", { name }));
    const panel = screen.getByRole("tabpanel", { name });
    expect(panel.textContent).toContain(text);
    expect(panel.textContent).toContain("pk_demo");
  }
});

it("rotates the public key only after a confirmation", async () => {
  const calls = await setup(["read", "manage"]);
  await click(screen.getByRole("button", { name: "Rotate key" }));
  const dialog = screen.getByRole("dialog", { name: "Rotate the public key?" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(dialog.textContent).toContain("App versions using the old key will stop sending data.");
  expect(calls).toEqual([]);
  await click(within(dialog).getByRole("button", { name: "Rotate key" }));
  expect(calls).toEqual(["POST /api/apps/app_1/rotate-key"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes the signing secret and reports a failure", async () => {
  const calls = await setup(["read", "manage"], () => Response.json({ error: "Try again" }, { status: 500 }));
  await click(screen.getByRole("button", { name: "Remove secret" }));
  expect(calls).toEqual(['PATCH /api/apps/app_1 {"rcSigningSecret":null}']);
  const form = screen.getByLabelText(/Signing secret/).closest("form") as HTMLElement;
  expect(within(form).getByRole("alert")).toBeTruthy();
});

it("deletes the app only after its name is typed", async () => {
  history.replaceState(null, "", "#/apps/app_1/settings");
  let reply = Response.json({ error: "Try again" }, { status: 500 });
  const calls = await setup(["read", "manage"], () => reply);
  await click(screen.getByRole("button", { name: "Delete this app" }));
  const dialog = screen.getByRole("dialog", { name: "Delete “Demo”?" });
  const field = within(dialog).getByLabelText("Type Demo to confirm");
  const confirm = within(dialog).getByRole("button", { name: "Delete app" }) as HTMLButtonElement;
  expect(document.activeElement).toBe(field);
  expect(confirm.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "demo" } });
  expect(confirm.disabled).toBe(true);
  await act(async () => void fireEvent.submit(field.closest("form") as HTMLFormElement));
  expect(calls).toEqual([]);

  fireEvent.change(field, { target: { value: "Demo" } });
  await click(confirm);
  expect(within(dialog).getByRole("alert").textContent).toBe("Try again");
  expect(location.hash).toBe("#/apps/app_1/settings");

  reply = new Response(null, { status: 204 });
  await click(confirm);
  expect(calls).toEqual(["DELETE /api/apps/app_1", "DELETE /api/apps/app_1"]);
  expect(location.hash).toBe("#/");
});

it("offers to delete the app only to people who can manage it", async () => {
  await setup(["read", "write"]);
  expect(screen.queryByRole("button", { name: "Delete this app" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete app" })).toBeNull();
});
