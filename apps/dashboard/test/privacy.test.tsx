// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { PrivacyState, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const principal = (role: "admin" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: null,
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
const settings: PrivacyState = {
  scrub: true,
  scrubKeys: ["dni"],
  retention: { analyticsDays: 365, errorsDays: null, feedbackDays: 14, screenshotDays: null, revenueDays: null },
  lastSweepAt: null,
};
const noneDeleted = { events: 0, sessions: 0, perf: 0, users: 0, errors: 0, issues: 0, feedback: 0, screenshots: 0, revenue: 0 };

type Call = { method: string; path: string; body: any; headers: Record<string, string> };
const serve = (routes: Record<string, (call: Call) => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? "GET",
      path: String(url).split("?")[0] as string,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};

const privacyRoutes = (saved: (call: Call) => Response) => ({
  "GET /api/apps/app_1": () => Response.json(app),
  "GET /api/apps/app_1/privacy": () => Response.json(settings),
  "PUT /api/apps/app_1/privacy": saved,
});

const renderTab = (who: Principal, tab: string, sub: string[] = []) =>
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab={tab} sub={sub} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("loads the privacy settings, including a custom retention period", async () => {
  serve(privacyRoutes(() => Response.json({})));
  renderTab(admin, "privacy");
  const scrub = (await screen.findByRole("checkbox", { name: /Scrub personal data/ })) as HTMLInputElement;
  expect(scrub.checked).toBe(true);
  expect(within(screen.getByRole("list", { name: "Extra keys" })).getByText("dni")).toBeTruthy();
  expect((screen.getByRole("combobox", { name: "Analytics" }) as HTMLSelectElement).value).toBe("365");
  expect((screen.getByRole("combobox", { name: "Errors" }) as HTMLSelectElement).value).toBe("forever");
  const feedback = screen.getByRole("combobox", { name: "Feedback" }) as HTMLSelectElement;
  expect(feedback.value).toBe("14");
  expect(feedback.selectedOptions[0]?.textContent).toBe("14 days");
  expect(screen.getByText(/Last cleanup:/).textContent).toContain("never");
  expect(screen.getByRole("button", { name: "Save privacy settings" }).getAttribute("aria-disabled")).toBe("true");
});

it("saves without asking when no retention period gets shorter", async () => {
  const calls = serve(
    privacyRoutes((call) =>
      Response.json({ ...call.body, lastSweepAt: Date.UTC(2026, 0, 2), deleted: noneDeleted }, { status: 200 }),
    ),
  );
  renderTab(admin, "privacy");
  await screen.findByRole("checkbox", { name: /Scrub personal data/ });

  // Keys are validated like the server does before they are added.
  const input = screen.getByRole("textbox", { name: "New key" });
  fireEvent.change(input, { target: { value: "a" } });
  await click(screen.getByRole("button", { name: "Add key" }));
  expect(screen.getByRole("alert").textContent).toBe("Use 2 to 60 characters.");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(input, { target: { value: "home address" } });
  await click(screen.getByRole("button", { name: "Add key" }));
  expect(screen.getByRole("alert").textContent).toBe("Use only letters, digits and _ . -");
  fireEvent.change(input, { target: { value: "DNI" } });
  await click(screen.getByRole("button", { name: "Add key" }));
  expect(screen.getByRole("alert").textContent).toBe("That key is already in the list.");
  fireEvent.change(input, { target: { value: "Home.Address" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await click(screen.getByRole("button", { name: "Remove dni" }));

  fireEvent.click(screen.getByRole("checkbox", { name: /Scrub personal data/ }));
  // Longer periods and "keep forever" delete nothing, so they need no confirmation.
  fireEvent.change(screen.getByRole("combobox", { name: "Analytics" }), { target: { value: "730" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Feedback" }), { target: { value: "forever" } });
  await click(screen.getByRole("button", { name: "Save privacy settings" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
    scrub: false,
    scrubKeys: ["home.address"],
    retention: { analyticsDays: 730, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
  });
  expect(screen.getByRole("status").textContent).toBe("Privacy settings saved.");
  expect(screen.getByText(/Last cleanup:/).textContent).not.toContain("never");
  expect(screen.getByRole("button", { name: "Save privacy settings" }).getAttribute("aria-disabled")).toBe("true");
});

it("confirms before a shorter retention deletes data and reports what was deleted", async () => {
  const calls = serve(
    privacyRoutes((call) =>
      Response.json({
        ...call.body,
        lastSweepAt: Date.now(),
        deleted: { ...noneDeleted, events: 1200, sessions: 1, revenue: 3 },
      }),
    ),
  );
  renderTab(admin, "privacy");
  await screen.findByRole("checkbox", { name: /Scrub personal data/ });
  fireEvent.change(screen.getByRole("combobox", { name: "Analytics" }), { target: { value: "90" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Revenue" }), { target: { value: "30" } });
  await click(screen.getByRole("button", { name: "Save privacy settings" }));

  const dialog = screen.getByRole("dialog", { name: "Delete older data now?" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  const items = within(dialog)
    .getAllByRole("listitem")
    .map((li) => li.textContent);
  expect(items).toEqual([
    "Events, sessions, performance and user profiles older than 90 days",
    "RevenueCat purchase events older than 30 days",
  ]);
  expect(within(dialog).getByText(/changes revenue history/)).toBeTruthy();

  // Cancelling sends nothing.
  await click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);

  await click(screen.getByRole("button", { name: "Save privacy settings" }));
  await click(screen.getByRole("button", { name: "Delete and save" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toBe(
    "Privacy settings saved. Deleted 1,200 events, 1 session, 3 purchase events.",
  );
});

it("shows server errors inside the confirmation", async () => {
  serve(privacyRoutes(() => Response.json({ error: "Invalid privacy settings" }, { status: 400 })));
  renderTab(admin, "privacy");
  await screen.findByRole("checkbox", { name: /Scrub personal data/ });
  fireEvent.change(screen.getByRole("combobox", { name: "Errors" }), { target: { value: "30" } });
  await click(screen.getByRole("button", { name: "Save privacy settings" }));
  const dialog = screen.getByRole("dialog");
  await click(within(dialog).getByRole("button", { name: "Delete and save" }));
  expect(within(dialog).getByRole("alert").textContent).toBe("Invalid privacy settings");
});

it("shows the privacy settings read-only to a viewer", async () => {
  serve(privacyRoutes(() => Response.json({})));
  renderTab(viewer, "privacy");
  const scrub = (await screen.findByRole("checkbox", { name: /Scrub personal data/ })) as HTMLInputElement;
  expect(scrub.disabled).toBe(true);
  expect((screen.getByRole("combobox", { name: "Analytics" }) as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText(/Only people who can manage apps can change privacy settings/)).toBeTruthy();
  expect(screen.getByText("dni")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove dni" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "New key" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save privacy settings" })).toBeNull();
});

const timeline = {
  userKey: "user_1",
  traits: {},
  summary: { sessions: 1, first_seen: 0, last_seen: 0, crashes: 0, platforms: null, versions: null, ltv: null },
  subscriptions: [],
  timeline: [],
};
const userRoutes = (exported: () => Response) => ({
  "GET /api/apps/app_1": () => Response.json(app),
  "GET /api/apps/app_1/users/user_1": () => Response.json(timeline),
  "GET /api/apps/app_1/users/user_1/export": exported,
});

it("hides the data export from principals that cannot manage the app", async () => {
  serve(userRoutes(() => Response.json({})));
  renderTab(viewer, "users", ["user_1"]);
  await screen.findByRole("heading", { name: "user_1" });
  expect(screen.queryByRole("button", { name: "Download data (JSON)" })).toBeNull();
});

it("downloads the user's data as a JSON file", async () => {
  const calls = serve(
    userRoutes(
      () =>
        new Response(JSON.stringify({ app: "app_1", user: "user_1", events: [] }), {
          headers: {
            "content-type": "application/json",
            "content-disposition": 'attachment; filename="pulso-app_1-user_1.json"',
          },
        }),
    ),
  );
  const created: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    created.push(blob as Blob);
    return "blob:export";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const downloads: { href: string; download: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ href: this.getAttribute("href") ?? "", download: this.download });
  });

  renderTab(admin, "users", ["user_1"]);
  await click(await screen.findByRole("button", { name: "Download data (JSON)" }));

  const request = calls.find((c) => c.path.endsWith("/export"));
  expect(request?.headers["x-requested-with"]).toBe("pulso");
  expect(downloads).toEqual([{ href: "blob:export", download: "pulso-app_1-user_1.json" }]);
  expect(JSON.parse(await created[0]!.text())).toEqual({ app: "app_1", user: "user_1", events: [] });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("reports a failed export", async () => {
  serve(userRoutes(() => Response.json({ error: "forbidden" }, { status: 403 })));
  renderTab(admin, "users", ["user_1"]);
  await click(await screen.findByRole("button", { name: "Download data (JSON)" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not download the user’s data: You do not have permission to do that.",
  );
});
