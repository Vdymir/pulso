import { afterEach, describe, expect, jest, test } from "bun:test";
import { PersistentQueue } from "../src/queue.js";
import { createWriter, memoryStorage } from "../src/storage.js";
import type { StorageAdapter } from "../src/types.js";

type Item = { id: string };

const queue = (storage: StorageAdapter) =>
  new PersistentQueue<Item>({
    storage,
    writer: createWriter(storage, () => undefined),
    key: "q",
    emergencyKey: "q:emergency",
    maxItems: 100,
    batchSize: 10,
    flushDelayMs: 60_000,
    persistDelayMs: 60_000,
    retryBaseMs: 60_000,
    retryMaxMs: 60_000,
    keepaliveMaxBytes: 60_000,
    send: () => Promise.resolve("retry"),
    log: () => undefined,
  });

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const ids = (raw: string | null | Promise<string | null>) => (JSON.parse(raw as string) as Item[]).map((item) => item.id);

/**
 * Asynchronous storage that answers reads in order, like AsyncStorage: a read returns the value from when it
 * was issued. Reads of the keys in `held` wait until `answer()`.
 */
const slowStorage = (disk: StorageAdapter, held: string[]) => {
  const waiting: (() => void)[] = [];
  const storage: StorageAdapter = {
    getItem: (key) => {
      const value = disk.getItem(key) as string | null;
      if (!held.includes(key)) return Promise.resolve(value);
      return new Promise<string | null>((resolve) => waiting.push(() => resolve(value)));
    },
    setItem: (key, value) => disk.setItem(key, value),
    removeItem: (key) => disk.removeItem?.(key),
  };
  const answer = async () => {
    for (const release of waiting.splice(0)) release();
    await settle();
  };
  return { storage, answer };
};

afterEach(() => {
  jest.useRealTimers();
});

describe("PersistentQueue persistence", () => {
  test("keeps the previous run's queue when the saved index cannot be read", async () => {
    const disk = memoryStorage();
    const previous = queue(disk);
    await previous.load();
    previous.push({ id: "old1" });
    previous.push({ id: "old2" }, { urgent: true });
    await settle();
    previous.close();
    const savedIndex = disk.getItem("q");
    expect(savedIndex).toContain("blocks");

    // The next run cannot read the index (storage error or a read that times out).
    const broken: StorageAdapter = {
      getItem: (key) => {
        if (key === "q") throw new Error("storage unavailable");
        return disk.getItem(key);
      },
      setItem: (key, value) => disk.setItem(key, value),
      removeItem: (key) => disk.removeItem?.(key),
    };
    const next = queue(broken);
    const loading = next.load();
    next.push({ id: "new1" }, { urgent: true });
    await loading;
    await settle();
    next.close();

    // The old index and its blocks stay untouched; the new event waits in the emergency copy.
    expect(disk.getItem("q")).toBe(savedIndex);

    const recovered = queue(disk);
    await recovered.load();
    expect(recovered.snapshot().map((item) => item.id)).toEqual(["old1", "old2", "new1"]);
    recovered.close();
  });

  test("keeps the previous run's crash report when an urgent event arrives before load", async () => {
    const disk = memoryStorage();
    await disk.setItem("q:emergency", JSON.stringify([{ id: "crash1" }]));

    const next = queue(disk);
    next.push({ id: "crash2" }, { urgent: true });
    expect(ids(disk.getItem("q:emergency"))).toEqual(["crash1", "crash2"]);

    await next.load();
    expect(next.snapshot().map((item) => item.id)).toEqual(["crash1", "crash2"]);
    next.close();
  });

  test("puts back the crash report an urgent write replaced while the slow read was pending", async () => {
    const disk = memoryStorage();
    await disk.setItem("q:emergency", JSON.stringify([{ id: "crash1" }]));
    const { storage, answer } = slowStorage(disk, ["q:emergency"]);

    const next = queue(storage);
    next.push({ id: "crash2" }, { urgent: true });
    await answer();

    expect(ids(disk.getItem("q:emergency"))).toEqual(["crash1", "crash2"]);
    await next.load();
    expect(next.snapshot().map((item) => item.id)).toEqual(["crash1", "crash2"]);
    next.close();
  });

  test("merges a crash report whose read misses the load timeout instead of overwriting it", async () => {
    const disk = memoryStorage();
    const previous = queue(disk);
    await previous.load();
    previous.push({ id: "old1" }, { urgent: true });
    await settle();
    previous.close();
    await disk.setItem("q:emergency", JSON.stringify([{ id: "crash1" }]));
    const savedIndex = disk.getItem("q");

    // Cold start on slow storage: neither the index nor the emergency copy answers within the load timeout.
    const { storage, answer } = slowStorage(disk, ["q", "q:emergency"]);
    jest.useFakeTimers();
    const next = queue(storage);
    let loaded = false;
    const loading = next.load().then(() => {
      loaded = true;
    });
    next.push({ id: "app_open" });
    jest.advanceTimersByTime(3_999);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(loaded).toBe(false);
    jest.advanceTimersByTime(1);
    await loading;
    jest.useRealTimers();
    await next.flush(); // the send fails and the queue persists: the unread copy must stay as it was
    expect(disk.getItem("q")).toBe(savedIndex);
    expect(ids(disk.getItem("q:emergency"))).toEqual(["crash1"]);

    await answer();
    expect(next.snapshot().map((item) => item.id)).toEqual(["crash1", "app_open"]);
    expect(ids(disk.getItem("q:emergency"))).toEqual(["crash1", "app_open"]);
    next.close();

    const recovered = queue(disk);
    await recovered.load();
    expect(recovered.snapshot().map((item) => item.id)).toEqual(["old1", "crash1", "app_open"]);
    recovered.close();
  });
});
