// @vitest-environment happy-dom
import { render, act } from "@testing-library/react";
import { expect, it, vi } from "bun:test";
import { fakeServer, options } from "./helpers.js";
import { createExpoPulso, PulsoProvider } from "../../expo/index.js";

const device = vi.hoisted(() => ({ segments: ["users", "[id]"], handlers: new Set(), unsubscribe: vi.fn(), native: null }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => device.native }));
vi.mock("@vdymirlabs/pulso/react", () => import("../src/react.js"));
vi.mock("@vdymirlabs/pulso/modules", () => import("../src/modules.js"));
vi.mock("expo-router", () => ({ useSegments: () => device.segments }));
vi.mock("expo-application", () => ({ nativeApplicationVersion: "3.0", nativeBuildVersion: "9" }));
vi.mock("expo-device", () => ({ modelName: "Phone" }));
vi.mock("expo-updates", () => ({ updateId: "ota", runtimeVersion: "r", channel: "test" }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("@react-native-community/netinfo", () => ({ default: { addEventListener: () => device.unsubscribe } }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "17" },
  AppState: {
    currentState: "active",
    addEventListener: (_, fn) => {
      device.handlers.add(fn);
      return { remove: () => device.handlers.delete(fn) };
    },
  },
}));

it("records route segments, excludes background time and removes listeners", async () => {
  const server = fakeServer();
  const c = createExpoPulso(options({ app: {}, fetch: server.fetch }));
  await c.ready;
  const now = vi.spyOn(Date, "now").mockReturnValue(10000);
  const view = render(
    <PulsoProvider client={c}>
      <span />
    </PulsoProvider>,
  );
  now.mockReturnValue(10100);
  act(() => {
    for (const fn of device.handlers) fn("background");
  });
  now.mockReturnValue(20100);
  act(() => {
    for (const fn of device.handlers) fn("active");
  });
  now.mockReturnValue(20200);
  device.segments = ["home"];
  view.rerender(
    <PulsoProvider client={c}>
      <span />
    </PulsoProvider>,
  );
  now.mockRestore();
  await c.flush();
  const events = server.events();
  expect(events.filter((e) => e.kind === "screen").map((e) => e.name)).toEqual(["/users/[id]", "/home"]);
  expect(events.find((e) => e.name === "screen.duration")?.value).toBe(200);
  expect(events.find((e) => e.name === "app_open")?.ctx).toMatchObject({ updateId: "ota", appVersion: "3.0" });
  view.unmount();
  c.close();
  expect(device.handlers.size).toBe(0);
  expect(device.unsubscribe).toHaveBeenCalledOnce();
});

it("reads the launch from pulso-native so app.start counts from the process", async () => {
  const server = fakeServer();
  const launches = [{ processAgeMs: 800, background: false }];
  device.native = { readLaunch: () => launches.shift() ?? null };
  const sources = [];
  // The second client is what an over-the-air update or a reload creates in the same process.
  for (const publicKey of ["pk_first", "pk_reload"]) {
    const c = createExpoPulso(options({ app: {}, fetch: server.fetch, publicKey }));
    c.markAppReady();
    await c.flush();
    c.close();
    sources.push(server.events().findLast((e) => e.name === "app.start").attrs.source);
  }
  device.native = null;
  expect(sources).toEqual(["process", "sdk_init"]);
});

it("adds remote config only when asked, with the config key header and no key in the URL", async () => {
  const server = fakeServer((path) =>
    path === "/v1/config" ? { json: { version: 1, values: { on: { type: "boolean", value: true } } } } : { json: {} },
  );
  const withConfig = createExpoPulso(
    options({
      app: {},
      fetch: server.fetch,
      defaults: { beta: true },
      config: { configKey: "pck_demo", defaults: { on: false } },
    }),
  );
  await withConfig.ready;
  await withConfig.refreshConfig();
  expect(withConfig.getBoolean("on")).toBe(true);
  const call = server.calls.find((c) => c.path === "/v1/config");
  expect(call.method).toBe("GET");
  expect(call.headers["x-pulso-config-key"]).toBe("pck_demo");
  expect(call.key).toBeNull();
  // The rest of Pulso stays: the same methods and consents as the plain client, with events and flags on the wire.
  withConfig.track("purchase");
  await withConfig.refreshFlags();
  await withConfig.flush();
  expect(server.events().map((e) => e.name)).toContain("purchase");
  expect(withConfig.getFlag("beta")).toBe(true);
  const before = server.calls.filter((c) => c.path === "/v1/config").length;
  // Without the option, the client is the plain one and asks for no config.
  const plain = createExpoPulso(options({ app: {}, fetch: server.fetch }));
  await plain.ready;
  expect(Object.keys(plain).filter((method) => !(method in withConfig))).toEqual([]);
  expect(withConfig.getConsent()).toEqual(plain.getConsent());
  withConfig.close();
  await plain.flush();
  plain.close();
  expect(server.calls.filter((c) => c.path === "/v1/config")).toHaveLength(before);
});
