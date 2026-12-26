import { afterEach, describe, expect, it, vi } from "bun:test";
import { createPulso } from "../src/index.js";
import type { AppLaunch, PulsoOptions } from "../src/index.js";
import { nativeLaunch } from "../../native/index.js";
import { fakeServer, options } from "./helpers.js";

const expo = vi.hoisted(() => ({ module: null as unknown }));
// eslint-disable-next-line @typescript-eslint/no-floating-promises -- Bun hoists only a bare vi.mock statement above the imports
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => (name === "PulsoNative" ? expo.module : null),
}));

afterEach(() => vi.restoreAllMocks());

/** The `app.start` events of a client whose app is ready `readyAfter` ms after creating it. */
const starts = async (launch: AppLaunch | null | undefined, readyAfter = 200, extra: Partial<PulsoOptions> = {}) => {
  const server = fakeServer();
  const at = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(at);
  const client = createPulso(options({ fetch: server.fetch, app: { platform: "ios" }, launch, ...extra }));
  now.mockReturnValue(at + readyAfter);
  client.markAppReady();
  now.mockRestore();
  await client.flush();
  client.close();
  return server.events().filter((e: any) => e.name === "app.start");
};

describe("app.start", () => {
  it("counts from the process and says what came before the client", async () => {
    const [start] = await starts({ processAgeMs: 800, background: false });
    expect(start).toMatchObject({ value: 1000, attrs: { type: "cold", source: "process", beforeSdkMs: 800 } });
  });

  it("counts from the client when the process start is unknown", async () => {
    // Without the native module, after a reload, and when iOS prewarmed the process.
    for (const launch of [undefined, null, { background: false }, { processAgeMs: Number.NaN }]) {
      const [start] = await starts(launch);
      expect(start).toMatchObject({ value: 200 });
      expect(start.attrs).toEqual({ type: "cold", source: "sdk_init" });
    }
  });

  it("drops starts nobody waited for", async () => {
    expect(await starts({ processAgeMs: 800, background: true })).toEqual([]);
    expect(await starts({ processAgeMs: 179_900 })).toEqual([]);
    expect(await starts(null, 180_001)).toEqual([]);
  });

  it("ignores the native launch in browsers", async () => {
    const [start] = await starts({ processAgeMs: 800, background: true }, 200, { app: { platform: "web" } });
    expect(start.attrs).toEqual({ type: "cold", source: "navigation" });
  });
});

describe("nativeLaunch", () => {
  it("returns what the module knows, and null without it or with an older one", () => {
    expo.module = { readLaunch: () => ({ processAgeMs: 800, background: false }) };
    expect(nativeLaunch()).toEqual({ processAgeMs: 800, background: false });
    expo.module = { readCrashes: () => [] };
    expect(nativeLaunch()).toBeNull();
    expo.module = null;
    expect(nativeLaunch()).toBeNull();
  });
});
