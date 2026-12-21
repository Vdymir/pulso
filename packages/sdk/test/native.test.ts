import { beforeEach, describe, expect, it, vi } from "bun:test";
import { createPulso } from "../src/index.js";
import { nativeCrashes } from "../../native/index.js";
import { fakeServer, options } from "./helpers.js";

interface Report {
  type: string;
  ts: number;
  message?: string;
  fatal?: boolean;
}

/** A fake PulsoNative module. `readCrashes` drains what was delivered, like the native cursor. */
const fakeNative = (events = true) => {
  const listeners = new Set<() => void>();
  let stored: Report[] = [];
  const module: Record<string, unknown> = {
    readCrashes: vi.fn(async () => stored.splice(0)),
  };
  if (events)
    module.addListener = (name: string, listener: () => void) => {
      expect(name).toBe("onCrashesDelivered");
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    };
  return {
    module,
    readCrashes: module.readCrashes as ReturnType<typeof vi.fn>,
    listeners,
    get stored() {
      return stored;
    },
    /** What the iOS module does when MetricKit hands it new payloads while the app runs. */
    deliver(...reports: Report[]) {
      stored = [...stored, ...reports];
      for (const listener of listeners) listener();
    },
  };
};

const expo = vi.hoisted(() => ({ module: null as unknown }));
// eslint-disable-next-line @typescript-eslint/no-floating-promises -- Bun hoists only a bare vi.mock statement above the imports
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => (name === "PulsoNative" ? expo.module : null),
}));

const crash = (type: string, ts: number): Report => ({ type, ts, message: `${type} report` });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const start = async (native: ReturnType<typeof fakeNative> | null, consent = true) => {
  expo.module = native?.module ?? null;
  const server = fakeServer();
  const client = createPulso(
    options({ fetch: server.fetch, consent: { analytics: true, crashes: consent }, integrations: [nativeCrashes()] }),
  );
  await client.ready;
  await settle();
  const errors = async () => {
    await client.flush();
    return server.events().filter((e: any) => e.kind === "error");
  };
  return { client, errors };
};

describe("nativeCrashes", () => {
  beforeEach(() => {
    expo.module = null;
  });

  it("forwards reports delivered while the app runs, each once", async () => {
    const native = fakeNative();
    native.deliver(crash("MetricKitCrash", 1_700_000_000_000));
    const { client, errors } = await start(native);
    expect(native.listeners.size).toBe(1);

    native.deliver(crash("MetricKitCrash", 1_700_000_000_100), { ...crash("AppHang", 1_700_000_000_200), fatal: false });
    // Deliveries with nothing new and overlapping reads must not repeat a report.
    native.deliver();
    native.deliver();
    await settle();

    const sent = await errors();
    expect(sent.map((e: any) => [e.type, e.ts, e.fatal])).toEqual([
      ["MetricKitCrash", 1_700_000_000_000, true],
      ["MetricKitCrash", 1_700_000_000_100, true],
      ["AppHang", 1_700_000_000_200, false],
    ]);
    expect(sent.every((e: any) => e.sessionId === undefined && e.tags.source === "native")).toBe(true);
    client.close();
  });

  it("does not read deliveries without crash consent and keeps them for later", async () => {
    const native = fakeNative();
    const { client, errors } = await start(native);
    expect(native.readCrashes).toHaveBeenCalledTimes(1);

    client.setConsent({ crashes: false });
    native.deliver(crash("MetricKitCrash", 1_700_000_000_000));
    await settle();
    expect(native.readCrashes).toHaveBeenCalledTimes(1);
    expect(native.stored).toHaveLength(1);
    expect(await errors()).toEqual([]);

    client.setConsent({ crashes: true });
    native.deliver();
    await settle();
    expect((await errors()).map((e: any) => e.ts)).toEqual([1_700_000_000_000]);
    client.close();
  });

  it("does nothing when crash consent is missing at start", async () => {
    const native = fakeNative();
    native.deliver(crash("MetricKitCrash", 1_700_000_000_000));
    const { client, errors } = await start(native, false);
    expect(native.listeners.size).toBe(0);
    expect(native.readCrashes).not.toHaveBeenCalled();
    expect(await errors()).toEqual([]);
    client.close();
  });

  it("stops listening when the client closes", async () => {
    const native = fakeNative();
    const { client } = await start(native);
    expect(native.listeners.size).toBe(1);
    client.close();
    expect(native.listeners.size).toBe(0);
    native.deliver(crash("MetricKitCrash", 1_700_000_000_000));
    await settle();
    expect(native.readCrashes).toHaveBeenCalledTimes(1);
  });

  it("still reads at start when the module cannot emit events, and tolerates a missing module", async () => {
    const native = fakeNative(false);
    native.deliver(crash("AndroidCrash", 1_700_000_000_000));
    const first = await start(native);
    expect((await first.errors()).map((e: any) => e.type)).toEqual(["AndroidCrash"]);
    first.client.close();

    const second = await start(null);
    expect(await second.errors()).toEqual([]);
    second.client.close();
  });
});
