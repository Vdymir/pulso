// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal } from "../src/api.ts";
import { App } from "../src/App.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

const portfolio = { apps: [], totals: { netRevenue: 0, mrr: 0, activeUsers: 0, activeSubscriptions: 0 } };
const viewer: Principal = {
  kind: "member",
  id: "m1",
  name: "Ana",
  email: "ana@example.invalid",
  role: "viewer",
  permissions: ["read"],
  appIds: ["app_1"],
};
const owner: Principal = {
  kind: "owner",
  id: "owner",
  name: "Owner",
  role: "owner",
  permissions: ["read", "write", "sourcemaps", "manage", "admin"],
  appIds: null,
};

type Call = { method: string; path: string; body: any; headers: Record<string, string> };
type Route = (call: Call) => Response;

/** Stubs fetch with "METHOD /path" handlers and records every call. Unknown routes answer 401 like a signed-out server. */
const serve = (routes: Record<string, Route>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      path: String(url).split("?")[0] as string,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "unauthorized" }, { status: 401 });
  });
  return calls;
};

const signedOut = { "GET /api/auth/me": () => Response.json({ error: "unauthorized" }, { status: 401 }) };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

it("signs a member in with email and password and sends the CSRF header", async () => {
  const calls = serve({
    ...signedOut,
    "POST /api/auth/login": () => Response.json(viewer),
    "GET /api/portfolio": () => Response.json(portfolio),
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Sign in" });
  expect(screen.getByLabelText("Email").getAttribute("autocomplete")).toBe("username");
  expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("current-password");
  type("Email", " ana@example.invalid ");
  type("Password", "correct horse battery");
  await submit("Sign in");

  expect(await screen.findByRole("heading", { name: "Portfolio" })).toBeTruthy();
  const login = calls.find((c) => c.path === "/api/auth/login");
  expect(login?.body).toEqual({ email: "ana@example.invalid", password: "correct horse battery" });
  expect(login?.headers["x-requested-with"]).toBe("pulso");
  expect(calls.every((c) => c.headers["x-requested-with"] === "pulso")).toBe(true);
  expect(calls.some((c) => "authorization" in c.headers)).toBe(false);

  // A viewer limited to some apps sees who is signed in, but neither "New app" nor Access.
  const banner = screen.getByRole("banner");
  expect(within(banner).getByText("Ana")).toBeTruthy();
  expect(within(banner).getByText("Viewer")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New app" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Access" })).toBeNull();
});

it("signs the owner in with the admin token and shows the admin controls", async () => {
  const calls = serve({
    ...signedOut,
    "POST /api/auth/login": () => Response.json(owner),
    "GET /api/portfolio": () => Response.json(portfolio),
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Sign in" });
  fireEvent.click(screen.getByRole("button", { name: "Use the server’s admin token instead" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Admin token"));
  type("Admin token", "adm_secret");
  await submit("Sign in");

  expect(await screen.findByRole("button", { name: "New app" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Access" }).getAttribute("href")).toBe("#/access");
  expect(calls.find((c) => c.path === "/api/auth/login")?.body).toEqual({ token: "adm_secret" });
});

it("announces wrong credentials and rate limits", async () => {
  let attempt = 0;
  serve({
    ...signedOut,
    "POST /api/auth/login": () =>
      ++attempt === 1
        ? Response.json({ error: "Invalid credentials" }, { status: 401 })
        : Response.json({ error: "Too many attempts. Try again later." }, { status: 429, headers: { "retry-after": "120" } }),
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Sign in" });
  type("Email", "ana@example.invalid");
  type("Password", "wrong");
  await submit("Sign in");
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong email or password.");
  await submit("Sign in");
  expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Try again in 2 minutes.");
  expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
});

it("exchanges a token saved by older dashboards for a session once", async () => {
  localStorage.setItem("pulso:admin-token", "adm_legacy");
  const calls = serve({
    "POST /api/auth/login": () => Response.json(owner),
    "GET /api/portfolio": () => Response.json(portfolio),
  });
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Portfolio" })).toBeTruthy();
  expect(localStorage.getItem("pulso:admin-token")).toBeNull();
  expect(calls.find((c) => c.path === "/api/auth/login")?.body).toEqual({ token: "adm_legacy" });
});

it("goes back to sign-in when the session ends", async () => {
  serve({
    "GET /api/auth/me": () => Response.json(viewer),
    "GET /api/portfolio": () => Response.json({ error: "unauthorized" }, { status: 401 }),
  });
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Your session has ended. Sign in again.");
});

it("accepts an invitation, signs in and removes the secret from the address bar", async () => {
  window.location.hash = "#/invite/inv_secret";
  const calls = serve({
    ...signedOut,
    "POST /api/auth/invite": () => Response.json({ email: "ana@example.invalid", name: "Ana" }),
    "POST /api/auth/accept": () => Response.json(viewer),
    "GET /api/portfolio": () => Response.json(portfolio),
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Choose your password" });
  expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("ana@example.invalid");
  const password = screen.getByLabelText("New password");
  expect(password.getAttribute("autocomplete")).toBe("new-password");
  expect(screen.getByText("At least 12 characters.").id).toBe(password.getAttribute("aria-describedby") as string);

  type("New password", "short");
  type("Repeat the password", "short");
  await submit("Set password and sign in");
  expect(screen.getByRole("alert").textContent).toBe("Use at least 12 characters.");
  type("New password", "correct horse battery");
  await submit("Set password and sign in");
  expect(screen.getByRole("alert").textContent).toBe("The passwords do not match.");
  expect(calls.some((c) => c.path === "/api/auth/accept")).toBe(false);

  type("Repeat the password", "correct horse battery");
  await submit("Set password and sign in");
  expect(await screen.findByRole("heading", { name: "Portfolio" })).toBeTruthy();
  expect(window.location.hash).toBe("#/");
  const accept = calls.find((c) => c.path === "/api/auth/accept");
  expect(accept?.body).toEqual({ token: "inv_secret", password: "correct horse battery" });
  expect(accept?.headers["x-requested-with"]).toBe("pulso");
});

it("explains an expired invitation", async () => {
  window.location.hash = "#/invite/inv_old";
  serve({
    ...signedOut,
    "POST /api/auth/invite": () => Response.json({ error: "This invitation is invalid or has expired" }, { status: 404 }),
  });
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toBe("This invitation is invalid or has expired");
  expect(screen.getByRole("link", { name: "Go to sign in" }).getAttribute("href")).toBe("#/");
});

it("signs out through the server", async () => {
  const calls = serve({
    "GET /api/auth/me": () => Response.json(viewer),
    "GET /api/portfolio": () => Response.json(portfolio),
    "POST /api/auth/logout": () => new Response(null, { status: 204 }),
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Portfolio" });
  await submit("Sign out");
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
  expect(calls.find((c) => c.path === "/api/auth/logout")?.headers["x-requested-with"]).toBe("pulso");
});
