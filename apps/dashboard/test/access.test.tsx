// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AccessScreen } from "../src/Access.tsx";
import type { Member, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const principal = (role: "admin" | "editor" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: role === "admin" ? null : ["app_1"],
});
const admin = principal("admin", ["read", "write", "sourcemaps", "manage", "admin"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};
const member: Member = {
  id: "m2",
  email: "bea@example.invalid",
  name: "Bea",
  role: "editor",
  appIds: ["app_1"],
  status: "active",
  inviteExpiresAt: null,
  createdAt: 0,
  lastLoginAt: null,
};

type Call = { method: string; path: string; body: any };
const serve = (routes: Record<string, () => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? "GET",
      path: String(url).split("?")[0] as string,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route() : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};

const accessRoutes = {
  "GET /api/apps": () => Response.json([app]),
  "GET /api/access/members": () => Response.json([{ ...member, id: "self", name: "Self", role: "admin", appIds: null }, member]),
  "GET /api/access/tokens": () => Response.json([]),
};

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("tells non-admins they cannot manage access", () => {
  render(
    <AccessProvider principal={viewer}>
      <AccessScreen />
    </AccessProvider>,
  );
  expect(screen.getByRole("alert").textContent).toContain("Only admins can manage access.");
});

it("invites a member and shows the link once", async () => {
  const calls = serve({
    ...accessRoutes,
    "POST /api/access/members": () =>
      Response.json(
        { member: { ...member, id: "m3", name: "Cris", email: "cris@example.invalid", status: "invited" }, invite: "inv_123" },
        { status: 201 },
      ),
  });
  render(
    <AccessProvider principal={admin}>
      <AccessScreen />
    </AccessProvider>,
  );
  const table = await screen.findByRole("table");
  // Your own row has no actions; others can be edited, reset and removed.
  expect(within(table).getByText("(you)")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reset access for Bea" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove Self" })).toBeNull();

  await click(screen.getByRole("button", { name: "Invite member" }));
  const dialog = screen.getByRole("dialog", { name: "Invite member" });
  expect(document.activeElement).toBe(within(dialog).getByLabelText("Name"));
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Cris" } });
  fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "cris@example.invalid" } });
  fireEvent.click(within(dialog).getByRole("radio", { name: /^Editor/ }));
  // Limiting to some apps needs at least one of them.
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /^All apps/ }));
  expect((within(dialog).getByRole("button", { name: "Create invitation" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Demo" }));
  await click(within(dialog).getByRole("button", { name: "Create invitation" }));

  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "Cris",
    email: "cris@example.invalid",
    role: "editor",
    appIds: ["app_1"],
  });
  const shown = await screen.findByRole("dialog", { name: "Invitation link for Cris" });
  expect(shown.contains(document.activeElement)).toBe(true);
  expect(within(shown).getByText(`${location.origin}${location.pathname}#/invite/inv_123`)).toBeTruthy();
  expect(within(shown).getByText(/expires in 7 days/)).toBeTruthy();
});

it("hides the app choice for admins, who always reach every app", async () => {
  serve(accessRoutes);
  render(
    <AccessProvider principal={admin}>
      <AccessScreen />
    </AccessProvider>,
  );
  await click(await screen.findByRole("button", { name: "Edit Bea" }));
  const dialog = screen.getByRole("dialog", { name: "Edit Bea" });
  expect(within(dialog).getByRole("checkbox", { name: "Demo" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("radio", { name: /^Admin/ }));
  expect(within(dialog).queryByRole("checkbox", { name: "Demo" })).toBeNull();
  expect(within(dialog).getByText("Admins can open every app.")).toBeTruthy();
});

it("creates a read-only token for MCP and shows the secret once", async () => {
  const calls = serve({
    ...accessRoutes,
    "POST /api/access/tokens": () =>
      Response.json(
        {
          token: {
            id: "t1",
            name: "MCP",
            prefix: "pat_abcdefgh",
            scopes: ["read"],
            appIds: null,
            createdAt: 0,
            expiresAt: null,
            lastUsedAt: null,
          },
          secret: "pat_abcdefgh_full_secret",
        },
        { status: 201 },
      ),
  });
  render(
    <AccessProvider principal={admin}>
      <AccessScreen />
    </AccessProvider>,
  );
  await click(await screen.findByRole("button", { name: "Create token" }));
  const dialog = screen.getByRole("dialog", { name: "Create API token" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /^Read/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /^Source maps/ }));
  await click(within(dialog).getByRole("button", { name: "MCP (read only)" }));
  expect(within(dialog).getByRole("button", { name: "MCP (read only)" }).getAttribute("aria-pressed")).toBe("true");
  expect((within(dialog).getByRole("combobox", { name: "Expires after" }) as HTMLSelectElement).value).toBe("90");
  await click(within(dialog).getByRole("button", { name: "Create token" }));

  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "MCP",
    scopes: ["read"],
    appIds: null,
    expiresInDays: 90,
  });
  const shown = await screen.findByRole("dialog", { name: "Token “MCP” created" });
  expect(within(shown).getByText("pat_abcdefgh_full_secret")).toBeTruthy();
  expect(within(shown).getByText(/only time it is shown/)).toBeTruthy();
});

it("limits a token that publishes OTA updates to chosen apps", async () => {
  const calls = serve({
    ...accessRoutes,
    "POST /api/access/tokens": () => Response.json({ error: "Stop here" }, { status: 400 }),
  });
  render(
    <AccessProvider principal={admin}>
      <AccessScreen />
    </AccessProvider>,
  );
  await click(await screen.findByRole("button", { name: "Create token" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create API token" }));
  await click(dialog.getByRole("button", { name: "CI OTA updates" }));
  const all = dialog.getByRole("checkbox", { name: /^All apps/ }) as HTMLInputElement;
  const create = dialog.getByRole("button", { name: "Create token" }) as HTMLButtonElement;
  expect([all.checked, all.disabled, create.disabled]).toEqual([false, true, true]);
  fireEvent.click(dialog.getByRole("checkbox", { name: "Demo" }));
  await click(create);
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "CI OTA updates",
    scopes: ["ota"],
    appIds: ["app_1"],
    expiresInDays: 90,
  });
});

it("hides app management from viewers in Settings", async () => {
  serve({ "GET /api/apps/app_1": () => Response.json(app) });
  render(
    <AccessProvider principal={viewer}>
      <AppView appId="app_1" tab="settings" sub={[]} />
    </AccessProvider>,
  );
  await screen.findByRole("heading", { name: "Public key" });
  expect(screen.queryByRole("button", { name: "Rotate key" })).toBeNull();
  expect(screen.queryByLabelText("Signing secret")).toBeNull();
  expect(screen.getByText(/Only people who can manage apps/)).toBeTruthy();
});

it("shows flags read-only to viewers and editable to editors", async () => {
  const flag = { key: "new-paywall", type: "boolean", defaultValue: false, enabled: true, rules: [], rollout: null };
  serve({ "GET /api/apps/app_1": () => Response.json(app), "GET /api/apps/app_1/flags": () => Response.json([flag]) });
  const { unmount } = render(
    <AccessProvider principal={viewer}>
      <AppView appId="app_1" tab="flags" sub={[]} />
    </AccessProvider>,
  );
  const cell = await screen.findByText("new-paywall");
  expect(screen.queryByRole("button", { name: "New flag" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  await click(cell);
  // The whole form sits in a disabled fieldset.
  expect((screen.getByRole("textbox", { name: "Description" }).closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  unmount();

  render(
    <AccessProvider principal={principal("editor", ["read", "write", "sourcemaps"])}>
      <AppView appId="app_1" tab="flags" sub={[]} />
    </AccessProvider>,
  );
  expect(await screen.findByRole("button", { name: "New flag" })).toBeTruthy();
});
