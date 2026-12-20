// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Cohort, CohortMembership, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { blankDraft, describeCondition, draftOf, toInput } from "../src/tabs/Cohorts.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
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

const cohort: Cohort = {
  id: "c1",
  name: "Power buyers",
  description: "",
  definition: {
    match: "all",
    activeDays: 30,
    conditions: [
      { type: "event", op: "did", kind: "track", name: "purchase", count: 3, days: 30 },
      { type: "trait", key: "plan", op: "eq", value: "pro" },
    ],
  },
  createdBy: "self",
  createdAt: 1,
  updatedAt: 1,
};

const membership = (keys: string[], nextCursor: string | null = null): CohortMembership => ({
  size: 3,
  population: 12,
  members: keys.map((userKey) => ({ userKey, firstSeen: 1, lastSeen: Date.now(), sessions: 2 })),
  nextCursor,
  computedAt: Date.now(),
});

type Call = { method: string; path: string; query: string; body: any };
const serve = (routes: Record<string, (call: Call) => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const [path, query = ""] = String(url).split("?") as [string, string?];
    const call = {
      method: init.method ?? "GET",
      path,
      query,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};

const renderUsers = (who: Principal, sub: string[] = []) =>
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="users" sub={sub} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("converts drafts to API input and explains the first problem", () => {
  const draft = blankDraft();
  expect(toInput(draft)).toEqual({ problem: "Give the cohort a name." });
  draft.name = " Buyers ";
  expect(toInput(draft)).toEqual({ problem: "Condition 1: enter the event name." });
  draft.conditions[0] = { ...draft.conditions[0]!, name: "purchase", whereKey: "plan" };
  expect(toInput(draft)).toEqual({ problem: "Condition 1: enter both the property and its value, or neither." });
  draft.conditions[0] = { ...draft.conditions[0]!, whereValue: "pro", days: "400" };
  expect(toInput(draft)).toEqual({ problem: "Condition 1: use 1 to 365 days." });
  draft.conditions[0] = { ...draft.conditions[0]!, days: "7" };
  draft.conditions.push({ ...blankDraft().conditions[0]!, type: "trait", op: "gt", key: "age", value: "abc" });
  expect(toInput(draft)).toEqual({ problem: "Condition 2: enter a number." });
  draft.conditions[1] = { ...draft.conditions[1]!, value: "21" };
  expect(toInput(draft)).toEqual({
    input: {
      name: "Buyers",
      description: "",
      definition: {
        match: "all",
        activeDays: 30,
        conditions: [
          { type: "event", op: "did", kind: "track", name: "purchase", count: 1, days: 7, where: { key: "plan", value: "pro" } },
          { type: "trait", key: "age", op: "gt", value: 21 },
        ],
      },
    },
  });
  expect(toInput(draftOf(cohort))).toEqual({ input: { name: cohort.name, description: "", definition: cohort.definition } });
});

it("describes conditions in plain language", () => {
  expect(describeCondition(cohort.definition.conditions[0]!)).toBe("Did purchase at least 3 times in the last 30 days");
  expect(describeCondition({ type: "event", op: "did_not", kind: "screen", name: "paywall", count: 1, days: 7 })).toBe(
    "Did not do screen paywall in the last 7 days",
  );
  expect(describeCondition({ type: "trait", key: "email", op: "not_exists" })).toBe("Trait email is not set");
  expect(describeCondition({ type: "first_seen", op: "within", days: 7 })).toBe("First seen in the last 7 days");
  expect(describeCondition({ type: "revenue", op: "paid", days: 90 })).toBe("Paid in the last 90 days");
});

it("lists saved cohorts under the user search, without create controls for viewers", async () => {
  serve({ "GET /api/apps/app_1": () => Response.json(app), "GET /api/apps/app_1/cohorts": () => Response.json([cohort]) });
  renderUsers(viewer);
  const link = await screen.findByRole("link", { name: "Power buyers" });
  expect(link.getAttribute("href")).toBe("#/apps/app_1/users/cohorts/c1");
  expect(screen.getByText("Did purchase at least 3 times in the last 30 days · Trait plan is pro")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New cohort" })).toBeNull();
});

it("previews and creates a cohort", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "POST /api/apps/app_1/cohorts/preview": () => Response.json(membership(["ana", "ben", "cai"])),
    "POST /api/apps/app_1/cohorts": (call) =>
      Response.json({ ...call.body, id: "c2", createdBy: "self", createdAt: 1, updatedAt: 1 }, { status: 201 }),
  });
  renderUsers(editor, ["cohorts", "new"]);
  const form = await screen.findByRole("form", { name: "New cohort" });
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Buyers" } });
  await click(within(form).getByRole("button", { name: "Create cohort" }));
  expect(within(form).getByRole("alert").textContent).toBe("Condition 1: enter the event name.");
  expect(calls.some((c) => c.method === "POST")).toBe(false);

  fireEvent.change(within(form).getByPlaceholderText("purchase"), { target: { value: "purchase" } });
  await click(within(form).getByRole("button", { name: "Preview" }));
  expect(calls.find((c) => c.path.endsWith("/preview"))?.body).toEqual({
    definition: {
      match: "all",
      activeDays: 30,
      conditions: [{ type: "event", op: "did", kind: "track", name: "purchase", count: 1, days: 30 }],
    },
    limit: 10,
  });
  expect(within(form).getByText("3 of 12 active users (25.0%)", { exact: false })).toBeTruthy();
  expect(within(form).getByText("ben")).toBeTruthy();

  await click(within(form).getByRole("button", { name: "Create cohort" }));
  expect(calls.find((c) => c.method === "POST" && c.path === "/api/apps/app_1/cohorts")?.body.name).toBe("Buyers");
  expect(window.location.hash).toBe("#/apps/app_1/users/cohorts/c2");
});

it("shows members page by page and deletes a cohort", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/cohorts/c1": () => Response.json(cohort),
    "GET /api/apps/app_1/cohorts/c1/members": (call) =>
      Response.json(call.query.includes("cursor=") ? membership(["cai"]) : membership(["ana", "ben"], "next")),
    "DELETE /api/apps/app_1/cohorts/c1": () => new Response(null, { status: 204 }),
  });
  renderUsers(editor, ["cohorts", "c1"]);
  expect(await screen.findByRole("heading", { name: "Power buyers" })).toBeTruthy();
  expect(await screen.findByText("ana")).toBeTruthy();
  expect(screen.getByText("Trait plan is pro")).toBeTruthy();
  await click(screen.getByRole("button", { name: "Load more" }));
  expect(screen.getByText("cai")).toBeTruthy();
  expect(calls.at(-1)?.query).toContain("cursor=next");
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

  await click(screen.getByRole("button", { name: "Delete" }));
  await click(screen.getByRole("button", { name: "Delete cohort" }));
  expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  expect(window.location.hash).toBe("#/apps/app_1/users");
});

it("keeps viewers out of the editor", async () => {
  serve({ "GET /api/apps/app_1": () => Response.json(app), "GET /api/apps/app_1/cohorts/c1": () => Response.json(cohort) });
  renderUsers(viewer, ["cohorts", "c1", "edit"]);
  expect(await screen.findByText("Only people who can edit can create or change cohorts.")).toBeTruthy();
});

it("does not treat the sessions of a user named cohorts as a cohort", async () => {
  const calls = serve({ "GET /api/apps/app_1": () => Response.json(app) });
  renderUsers(viewer, ["cohorts", "sessions", "edit"]);
  expect(await screen.findByDisplayValue("cohorts")).toBeTruthy();
  expect(calls.some(({ path }) => path.includes("/cohorts/sessions") && !path.includes("/users/"))).toBe(false);
});
