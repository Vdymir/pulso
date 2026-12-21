// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
// A static import loads the locale under happy-dom before any other test file needs it.
import { EventsTab } from "../src/tabs/Events.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  // The next test file must load the locale again, in English.
  vi.resetModules();
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const stat = (name: string) => ({ name, count: 3, users: 2, last_seen: 0 });
const stubApi = () =>
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(String(url), "http://x").pathname;
    if (path.endsWith("/events"))
      return Response.json({ track: [stat("app_opened"), stat("purchase")], screen: [stat("app_opened")] });
    return Response.json({ name: "element_clicked", daily: [], props: ["tag"], values: [] });
  });

it("describes reserved events and leaves the app's own events as they are", async () => {
  stubApi();
  render(<EventsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  expect(await screen.findByText("App opened or back from the background (reserved name)")).toBeTruthy();
  expect(screen.getAllByText("app_opened")).toHaveLength(2);
  expect(screen.getByText("purchase").textContent).toBe("purchase");
});

it("describes a reserved event in its detail view, in Spanish", async () => {
  localStorage.setItem("pulso:language", "es");
  stubApi();
  // Re-import so the Spanish locale applies.
  vi.resetModules();
  const { EventsTab: SpanishEvents } = await import("../src/tabs/Events.tsx");
  render(<SpanishEvents app={app} days={30} sub={["element_clicked"]} reloadApp={() => {}} />);
  expect(await screen.findByText("Clic en un enlace o botón web (nombre reservado)")).toBeTruthy();
  expect(screen.getByText(/incluso si la captura automática está desactivada/)).toBeTruthy();
});
