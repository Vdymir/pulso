// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

const setup = async () => {
  vi.stubGlobal("fetch", async () => Response.json({ id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} }));
  render(<AppView appId="demo" tab="ajustes" sub={[]} />);
  return screen.findByRole("navigation", { name: "App sections" });
};

it("keeps desktop and compact navigation in sync for legacy routes", async () => {
  const nav = await setup();
  const links = within(nav).getAllByRole("link");
  const select = screen.getByRole("combobox", { name: "App sections" }) as HTMLSelectElement;
  const routes = links.map((link) => link.getAttribute("href"));
  expect(new Set(routes).size).toBe(routes.length);
  const original = [
    "overview",
    "events",
    "live",
    "funnels",
    "retention",
    "users",
    "revenue",
    "experiments",
    "flags",
    "errors",
    "performance",
    "feedback",
    "sdk-health",
    "privacy",
    "settings",
  ];
  expect(routes).toEqual(expect.arrayContaining(original.map((id) => "#/apps/demo/" + id)));
  expect(Array.from(select.options, (option) => "#/apps/demo/" + option.value)).toEqual(
    links.map((link) => link.getAttribute("href")),
  );
  expect(routes).toContain("#/apps/demo/alerts");
  expect(select.value).toBe("settings");
  expect(within(nav).getByRole("link", { current: "page" }).textContent).toBe("Settings");
  expect(routes).toContain("#/apps/demo/releases");
  fireEvent.change(select, { target: { value: "errors" } });
  expect(window.location.hash).toBe("#/apps/demo/errors");
});

it("opens the requested timeline with special characters preserved in the ID", async () => {
  await setup();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  user/1 #demo  " } });
  fireEvent.submit(screen.getByRole("search"));
  expect(window.location.hash).toBe("#/apps/demo/users/user%2F1%20%23demo");
});
