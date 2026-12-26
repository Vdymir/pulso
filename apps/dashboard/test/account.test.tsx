// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal } from "../src/api.ts";
import { Account } from "../src/Account.tsx";
import { AccessProvider } from "../src/session.tsx";

const member: Principal = {
  kind: "member",
  id: "m1",
  name: "Ana",
  email: "ana@example.com",
  role: "viewer",
  permissions: ["read"],
  appIds: null,
};
const owner: Principal = { kind: "owner", id: "owner", name: "Owner", role: "owner", permissions: ["admin"], appIds: null };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const setup = async (principal: Principal, count: number, password = () => new Response(null, { status: 204 })) => {
  const sent: { url: string; method: string | undefined; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET")
      sent.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/auth/password") return password();
    return Response.json(init?.method === "DELETE" ? { closed: count } : { count });
  });
  render(
    <AccessProvider principal={principal}>
      <Account />
    </AccessProvider>,
  );
  await screen.findByText(count ? /^Sign out of/ : "No other sessions");
  return sent;
};
const fill = (current: string, next: string, repeat = next) => {
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
  fireEvent.change(screen.getByLabelText("Repeat the new password"), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
};

it("changes the password of a member and says that the other sessions are closed", async () => {
  const sent = await setup(member, 2);
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  fill("old password here", "new password here");
  expect(await screen.findByText("Password changed. Your other sessions are closed.")).toBeTruthy();
  expect(sent).toEqual([
    { url: "/api/auth/password", method: "POST", body: { current: "old password here", password: "new password here" } },
  ]);
  expect(screen.queryByLabelText("Current password")).toBeNull();
  expect(screen.getByText("No other sessions")).toBeTruthy();
});

it("checks the new password before sending it, and points at a wrong current one", async () => {
  const sent = await setup(member, 0, () => Response.json({ error: "The current password is wrong" }, { status: 403 }));
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  fill("old password here", "short");
  expect(screen.getByRole("alert").textContent).toBe("Use at least 12 characters.");
  fill("old password here", "new password here", "another password");
  expect(screen.getByRole("alert").textContent).toBe("The passwords do not match.");
  expect(sent).toEqual([]);
  fill("not my password", "new password here");
  expect(await screen.findByText("The current password is wrong.")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("Current password"));
});

it("signs out of the other sessions", async () => {
  const sent = await setup(member, 2);
  fireEvent.click(screen.getByRole("button", { name: "Sign out of 2 other sessions" }));
  expect(await screen.findByText("Signed out of 2 other sessions.")).toBeTruthy();
  expect(sent).toEqual([{ url: "/api/auth/sessions/others", method: "DELETE", body: undefined }]);
  expect(screen.getByText("No other sessions")).toBeTruthy();
});

it("offers no password to someone who signed in with the admin token", async () => {
  await setup(owner, 1);
  expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out of 1 other session" })).toBeTruthy();
});
