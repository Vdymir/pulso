// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Digest, Principal } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { Digests, nextSend, schedule, toDigestInput } from "../src/tabs/Digests.tsx";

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

const weekly: Digest = {
  id: "g1",
  name: "Team",
  destinations: ["slack"],
  enabled: true,
  frequency: "weekly",
  weekday: 1,
  hour: 9,
  timeZone: "Asia/Kolkata",
  nextRunAt: Date.UTC(2026, 5, 15, 3, 30),
  createdAt: 1,
  updatedAt: 1,
};

type Call = { method: string; path: string; body: any };
const serve = () => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? "GET",
      path: String(url),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return call.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({});
  });
  return calls;
};

const show = async (digests: Digest[], options: { permissions?: Principal["permissions"]; destinations?: boolean } = {}) => {
  const permissions = options.permissions ?? ["read", "manage"];
  const done: string[] = [];
  render(
    <AccessProvider principal={principal(permissions)}>
      <Digests
        appId="app_1"
        destinations={options.destinations === false ? [] : [{ id: "slack", name: "Slack #team", type: "slack" }]}
        digests={digests}
        canManage={permissions.includes("manage")}
        busy={false}
        run={async (action, message) => {
          await action();
          done.push(message);
          return true;
        }}
        onSaved={(message) => done.push(message)}
      />
    </AccessProvider>,
  );
  await act(async () => {});
  return done;
};
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

it("shows the schedule and the next send in the digest's time zone", async () => {
  await show([weekly]);
  const table = screen.getByRole("table");
  expect(within(table).getByText("Every Monday at 09:00 (Asia/Kolkata)")).toBeDefined();
  expect(within(table).getByText(nextSend(weekly.nextRunAt as number, "Asia/Kolkata"))).toBeDefined();
  expect(nextSend(weekly.nextRunAt as number, "Asia/Kolkata")).toContain("9:00");
  expect(schedule({ frequency: "daily", hour: 7, timeZone: "UTC" })).toBe("Every day at 07:00 (UTC)");
});

it("creates a digest from labelled fields", async () => {
  const calls = serve();
  const done = await show([]);
  await click("New digest");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Weekly " } });
  fireEvent.change(screen.getByLabelText("Frequency"), { target: { value: "weekly" } });
  fireEvent.change(screen.getByLabelText("Day of the week"), { target: { value: "5" } });
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "17" } });
  fireEvent.change(screen.getByLabelText("Time zone", { exact: false }), { target: { value: "Europe/Madrid" } });
  await click("Create digest");
  expect(calls.find((c) => c.method === "POST")).toMatchObject({
    path: "/api/apps/app_1/digests",
    body: {
      name: "Weekly",
      destinations: ["slack"],
      enabled: true,
      frequency: "weekly",
      weekday: 5,
      hour: 17,
      timeZone: "Europe/Madrid",
    },
  });
  expect(done).toEqual(["Digest created."]);
});

it("edits, sends now and deletes", async () => {
  const calls = serve();
  const done = await show([weekly]);
  await click("Send Team now");
  expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/api/apps/app_1/digests/g1/send" });
  expect(done).toEqual(["Team queued as a test."]);
  await click("Edit Team");
  fireEvent.change(screen.getByLabelText("Frequency"), { target: { value: "daily" } });
  await click("Save digest");
  const put = calls.find((c) => c.method === "PUT") as Call;
  expect(put.path).toBe("/api/apps/app_1/digests/g1");
  expect(put.body).not.toHaveProperty("weekday");
  await click("Delete Team");
  await click("Delete digest");
  expect(calls.some((c) => c.method === "DELETE")).toBe(true);
});

it("is read-only without the manage permission", async () => {
  await show([weekly], { permissions: ["read"] });
  expect(screen.getByText("Team")).toBeDefined();
  expect(screen.queryByRole("button")).toBeNull();
});

it("explains that a destination is needed", async () => {
  await show([], { destinations: false });
  expect(screen.getByText(/Digests need a destination/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "New digest" })).toBeNull();
});

it("checks the draft before sending it", () => {
  const draft = { name: "A", destinations: ["slack"], enabled: true, frequency: "daily", weekday: 1, hour: 9 } as const;
  const problem = (changes: object) => toDigestInput({ ...draft, destinations: ["slack"], timeZone: "UTC", ...changes });
  expect(problem({ name: " " })).toHaveProperty("problem");
  expect(problem({ destinations: [] })).toHaveProperty("problem");
  expect(problem({ timeZone: "Mars/Olympus" })).toHaveProperty("problem");
  expect(problem({ timeZone: "" })).toHaveProperty("input.timeZone", "UTC");
});
