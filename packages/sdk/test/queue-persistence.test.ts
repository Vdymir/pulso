import { describe, expect, test } from "bun:test";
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
});
