// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Flag, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { flagState } from "../src/tabs/Flags.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const principal = (role: "editor" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: null,
});
const editor = principal("editor", ["read", "write"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};
const paywall: Flag = {
  key: "new-paywall",
  type: "boolean",
  defaultValue: false,
  enabled: true,
  description: "The new paywall",
  rules: [{ conditions: [{ attr: "platform", op: "eq", value: "ios" }], value: true }],
  rollout: { percentage: 50, value: true },
};

/** Opens the tab with one flag and records every write. */
const open = async (who: Principal, write: () => Response = () => Response.json({ ok: true })) => {
  const writes: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("?")[0] ?? "";
    const method = init.method ?? "GET";
    if (method !== "GET") {
      writes.push({ method, path, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      return write();
    }
    if (path === "/api/apps/app_1") return Response.json(app);
    if (path === "/api/apps/app_1/flags") return Response.json([paywall]);
    return Response.json({ error: "not found" }, { status: 404 });
  });
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="flags" sub={[]} />
    </AccessProvider>,
  );
  await screen.findByRole("button", { name: "new-paywall" });
  return writes;
};
const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("says in words what a flag does", () => {
  expect(flagState({ ...paywall, enabled: false })).toBe("Off");
  expect(flagState({ ...paywall, rollout: null })).toBe("On");
  expect(flagState(paywall)).toBe("On for 50%");
  expect(flagState({ ...paywall, type: "string", rollout: { percentage: 20, value: "b" } })).toBe('"b" for 20%');
});

it("turns a flag off from its row and keeps the rest of it", async () => {
  const writes = await open(editor);
  expect(screen.getByText("On for 50%")).toBeTruthy();
  await click(screen.getByRole("button", { name: "Disable new-paywall" }));
  const { key: _, ...body } = paywall;
  expect(writes).toEqual([{ method: "PUT", path: "/api/apps/app_1/flags/new-paywall", body: { ...body, enabled: false } }]);
  expect(screen.queryByRole("form")).toBeNull();
});

it("writes a rule as a sentence and saves it", async () => {
  const writes = await open(editor);
  await click(screen.getByRole("button", { name: "New flag" }));
  const form = screen.getByRole("form", { name: "New flag" });
  const key = within(form).getByRole("textbox", { name: /^Key/ });
  expect(document.activeElement).toBe(key);

  await click(within(form).getByRole("button", { name: "Save flag" }));
  expect(within(form).getByRole("alert").textContent).toBe("Enter a key, such as new-paywall.");
  // A new flag with a key in use would replace the other one.
  fireEvent.change(key, { target: { value: "new-paywall" } });
  await click(within(form).getByRole("button", { name: "Save flag" }));
  expect(within(form).getByRole("alert").textContent).toBe("Another flag already uses that key.");
  expect(writes).toEqual([]);

  fireEvent.change(key, { target: { value: " fast-search " } });
  await click(within(form).getByRole("button", { name: "Add rule" }));
  const rule = within(form).getByRole("group", { name: "Rule 1" });
  fireEvent.change(within(rule).getByRole("combobox", { name: "Operator" }), { target: { value: "in" } });
  fireEvent.change(within(rule).getByRole("textbox", { name: "Condition value" }), { target: { value: "ios, android" } });
  await click(within(form).getByRole("checkbox", { name: /Gradual rollout/ }));
  fireEvent.change(within(form).getByRole("spinbutton", { name: "Percentage" }), { target: { value: "250" } });
  await click(within(form).getByRole("button", { name: "Save flag" }));
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/apps/app_1/flags/fast-search",
      body: {
        type: "boolean",
        defaultValue: false,
        enabled: true,
        description: "",
        rules: [{ conditions: [{ attr: "platform", op: "in", value: "ios, android" }], value: true }],
        rollout: { percentage: 100, value: true },
      },
    },
  ]);
  expect(screen.queryByRole("form")).toBeNull();
});

it("deletes a flag only after confirmation and shows why it failed", async () => {
  const writes = await open(editor, () => Response.json({ error: "Database is busy" }, { status: 503 }));
  await click(screen.getByRole("button", { name: "Delete new-paywall" }));
  const dialog = screen.getByRole("dialog", { name: "Delete flag “new-paywall”?" });
  expect(within(dialog).getByText("Apps will revert to their default values.")).toBeTruthy();
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(writes).toEqual([]);
  await click(within(dialog).getByRole("button", { name: "Delete flag" }));
  await waitFor(() => expect(within(dialog).getByRole("alert")).toBeTruthy());
  expect(writes[0]?.method).toBe("DELETE");
});

it("lets a viewer read the rules of a flag without changing them", async () => {
  await open(viewer);
  expect(screen.queryByRole("button", { name: "New flag" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Disable|Delete/ })).toBeNull();
  await click(screen.getByRole("button", { name: "new-paywall" }));
  const form = screen.getByRole("form", { name: "Flag new-paywall" });
  expect(within(form).queryByRole("button", { name: "Save flag" })).toBeNull();
  expect(form.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
  await click(within(form).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("form")).toBeNull();
});
