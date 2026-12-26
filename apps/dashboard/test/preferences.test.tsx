// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";

const NOON = new Date(2026, 5, 1, 15, 5).getTime();
const principal = { kind: "owner", id: "owner", name: "Owner", role: "owner", permissions: ["admin", "read"], appIds: null };
let asked: string[];

const signedIn = () =>
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url === "/api/auth/me") return Response.json(principal);
    if (url === "/api/apps")
      return Response.json([
        { id: "one", name: "First app" },
        { id: "two", name: "Second app" },
      ]);
    if (url.startsWith("/api/portfolio")) return Response.json({ apps: [], totals: {}, daily: [] });
    return Response.json({ message: "not in this test" }, { status: 500 });
  });

/** A page load: every module starts again, as `preferences.ts` and `locale.ts` read the browser once. */
const open = async (hash = "") => {
  cleanup();
  vi.resetModules();
  window.location.hash = hash;
  const { App } = await import("../src/App.tsx");
  render(<App />);
};
const pressed = (group: string) => {
  const buttons = within(screen.getByRole("group", { name: group })).getAllByRole("button", { pressed: true });
  return buttons.map((button) => button.textContent);
};
const press = (group: string, name: string) =>
  fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));

beforeEach(() => {
  asked = [];
  signedIn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
  for (const name of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[name];
  vi.resetModules();
});

it("changes the look at once and keeps it after a reload", async () => {
  await open("#/preferences");
  expect(await screen.findByRole("heading", { name: "Preferences", level: 1 })).toBeTruthy();
  expect(pressed("Mode")).toEqual(["System"]);
  expect((screen.getByRole("radio", { name: "Pulso" }) as HTMLInputElement).checked).toBe(true);

  press("Mode", "Dark");
  fireEvent.click(screen.getByRole("radio", { name: "Ocean" }));
  press("Density", "Compact");
  press("Chart colors", "For color blindness");
  press("Motion", "Reduced");
  const { dataset } = document.documentElement;
  const chosen = { mode: "dark", theme: "ocean", density: "compact", series: "distinct", motion: "reduced" };
  expect({ ...dataset }).toEqual(chosen);

  for (const name of Object.keys(dataset)) delete dataset[name];
  await open("#/preferences");
  await screen.findByRole("radio", { name: "Ocean" });
  expect({ ...dataset }).toEqual(chosen);
  expect(pressed("Mode")).toEqual(["Dark"]);
  expect((screen.getByRole("radio", { name: "Ocean" }) as HTMLInputElement).checked).toBe(true);
});

it("shows how each hour format looks", async () => {
  await open("#/preferences");
  await screen.findByRole("heading", { name: "Preferences", level: 1 });
  expect(screen.getByText(/^For example: 3:00\sPM$/)).toBeTruthy();
  press("Hour format", "24 hours");
  expect(screen.getByText("For example: 15:00")).toBeTruthy();
});

it("ignores a saved value that no longer exists", async () => {
  localStorage.setItem("pulso:theme", "neon");
  await open("#/preferences");
  expect(((await screen.findByRole("radio", { name: "Pulso" })) as HTMLInputElement).checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe("pulso");
});

it.each([
  ["en", "auto", /3:05\sPM/, "15:00"],
  ["en", "24", /15:05/, "15:00"],
  ["es", "auto", /15:05/, "15:00"],
  ["es", "12", /3:05\sp\.\sm\./, "3:00 p. m."],
])("writes hours in %s with the format %s", async (language, hours, stamp, hour) => {
  localStorage.setItem("pulso:language", language);
  localStorage.setItem("pulso:hours", hours);
  vi.resetModules();
  const { date, hourOfDay } = await import("../src/format.ts");
  expect(date(NOON)).toMatch(stamp);
  expect(hourOfDay(15).replace(/\s/g, " ")).toBe(hour);
});

it("never writes midnight as 24:00", async () => {
  localStorage.setItem("pulso:hours", "24");
  vi.resetModules();
  const { date } = await import("../src/format.ts");
  expect(date(new Date(2026, 5, 1, 0, 5).getTime())).toMatch(/\b00:05/);
});

it("starts each visit with the default period and lets people change it", async () => {
  localStorage.setItem("pulso:days", "90");
  localStorage.setItem("pulso:period", "7");
  await open("#/");
  await screen.findByRole("heading", { name: "Portfolio", level: 1 });
  expect(pressed("Date range")).toEqual(["7 days"]);
  press("Date range", "30 days");
  expect(pressed("Date range")).toEqual(["30 days"]);

  // Another page of the same visit keeps the choice.
  window.location.hash = "#/apps/one/overview";
  window.dispatchEvent(new Event("hashchange"));
  await screen.findByRole("heading", { name: "Overview" });
  expect(pressed("Date range")).toEqual(["30 days"]);

  await open("#/");
  await screen.findByRole("heading", { name: "Portfolio", level: 1 });
  expect(pressed("Date range")).toEqual(["7 days"]);
});

it("opens the chosen app only when the address names no page", async () => {
  await open("#/preferences");
  const select = (await screen.findByRole("combobox", { name: "Start page" })) as HTMLSelectElement;
  await within(select).findByRole("option", { name: "Second app" });
  fireEvent.change(select, { target: { value: "app:two" } });

  await open();
  await screen.findByRole("heading", { name: "Overview" });
  expect(window.location.hash).toBe("#/apps/two/overview");

  await open("#/");
  expect(await screen.findByRole("heading", { name: "Portfolio", level: 1 })).toBeTruthy();
  expect(window.location.hash).toBe("#/");
});

it("opens the last app, or the portfolio when that app is gone", async () => {
  localStorage.setItem("pulso:start", "last");
  await open("#/apps/one/overview");
  await screen.findByRole("heading", { name: "Overview" });
  await open();
  await screen.findByRole("heading", { name: "Overview" });
  expect(window.location.hash).toBe("#/apps/one/overview");

  localStorage.setItem("pulso:last-app", "deleted");
  await open();
  expect(await screen.findByRole("heading", { name: "Portfolio", level: 1 })).toBeTruthy();
  expect(window.location.hash).toBe("");
});

it("asks for nothing more when the portfolio is the start page", async () => {
  await open();
  await screen.findByRole("heading", { name: "Portfolio", level: 1 });
  expect(asked).not.toContain("/api/apps");
});
