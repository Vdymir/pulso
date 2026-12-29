// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Module, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { installs } from "../src/tabs/settings/installs.ts";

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

const setup = async (modules: Module[], tab = "settings", permissions: Principal["permissions"] = ["read", "manage"]) => {
  const app = {
    id: "app_1",
    name: "Demo",
    publicKey: "pk_demo",
    createdAt: 0,
    modules,
    revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
  };
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "PATCH") {
      bodies.push(String(init.body));
      Object.assign(app, JSON.parse(String(init.body)));
    }
    if (url === "/api/apps/app_1") return Response.json(app);
    if (url === "/api/apps/app_1/modules")
      return Response.json({ modules: app.modules, lastData: { analytics: Date.now() - 1000, performance: 1, feedback: null } });
    return Response.json({ error: "not found" }, { status: 404 });
  });
  await act(
    async () =>
      void render(
        <AccessProvider principal={principal(permissions)}>
          <AppView appId="app_1" tab={tab} sub={[]} />
        </AccessProvider>,
      ),
  );
  return bodies;
};
const sections = () =>
  within(screen.getByRole("navigation", { name: "App sections" }))
    .getAllByRole("link")
    .map((a) => a.textContent);
const ALWAYS = ["Alerts", "Services", "OTA updates", "SDK health", "Privacy", "Settings"];

it("lists only the sections of the app's modules", async () => {
  await setup(["errors"]);
  expect(sections()).toEqual(["Overview", "Errors", "Releases", ...ALWAYS]);
  expect(screen.queryByText("Behavior")).toBeNull();
});

it("lists experiments and surveys only with analytics", async () => {
  await setup(["flags", "feedback"]);
  expect(sections()).toEqual(["Overview", "Feedback", "Flags", ...ALWAYS]);
  cleanup();
  await setup(["analytics", "flags", "feedback"]);
  expect(sections()).toEqual(expect.arrayContaining(["Experiments", "Surveys"]));
});

it("still opens a hidden section from a link, and lists it meanwhile", async () => {
  await setup(["errors"], "privacy");
  expect(sections()).not.toContain("Users");
  cleanup();
  await setup(["errors"], "users");
  expect(sections()).toContain("Users");
});

it("shows only the setup that the modules need", async () => {
  await setup(["errors"]);
  const jumps = within(screen.getByRole("group", { name: "On this page" }));
  expect(jumps.queryByRole("button", { name: "RevenueCat" })).toBeNull();
  expect(jumps.getByRole("button", { name: "Native debug files" })).toBeTruthy();
  const code = screen.getByRole("tabpanel", { name: "Web and Node" }).textContent;
  expect(code).toContain("pnpm add @vdymirlabs/pulso-errors");
  expect(code).toContain("createErrors({");
  expect(code).not.toContain("track(");
  cleanup();
  await setup(["revenue"]);
  expect(screen.queryByRole("tablist", { name: "Platform" })).toBeNull();
});

it("passes the modules to each SDK, and nothing when the app uses them all", () => {
  const code = (modules: Module[]) => installs("https://example.invalid", "pk_demo", modules).map((sdk) => sdk.code);
  const [web, expo, swift, kotlin, flutter, multiplatform] = code(["errors", "flags", "revenue"]);
  for (const js of [web, expo]) expect(js).toContain("modules: [errors(), flags(");
  expect(swift).toContain("modules: [.errors, .flags])");
  expect(kotlin).toContain("import dev.pulso.PulsoModule");
  expect(kotlin).toContain("modules = setOf(PulsoModule.ERRORS, PulsoModule.FLAGS),");
  expect(flutter).toContain("modules: {PulsoModule.errors, PulsoModule.flags},");
  expect(multiplatform).toContain("modules = setOf(dev.pulso.shared.PulsoModule.ERRORS, dev.pulso.shared.PulsoModule.FLAGS),");
  for (const whole of code(["errors", "analytics", "performance", "flags", "feedback"])) expect(whole).not.toMatch(/modules/i);
});

it("saves the modules, updates the navigation and warns about data that still arrives", async () => {
  const bodies = await setup(["errors", "analytics"]);
  expect(screen.queryByText(/Hidden modules with data/)).toBeNull();
  const save = screen.getByRole("button", { name: "Save modules" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /^Errors/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^Analytics/ }));
  expect(screen.getByText("Choose at least one module.")).toBeTruthy();
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /^Errors/ }));
  await act(async () => void fireEvent.click(save));
  expect(bodies).toEqual(['{"modules":["errors"]}']);
  expect(sections()).not.toContain("Events");
  // Performance got data long ago and feedback never did, so only analytics is worth a warning.
  expect(screen.getByText(/Hidden modules with data this week/).textContent).toMatch(
    /last arrived: Analytics \([^()]*\)\. Pulso/,
  );
  expect(screen.getByText("Modules saved")).toBeTruthy();
});

it("shows the modules without changing them to people who cannot manage the app", async () => {
  await setup(["errors"], "settings", ["read"]);
  expect((screen.getByRole("group", { name: "Modules" }) as HTMLFieldSetElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save modules" })).toBeNull();
});
