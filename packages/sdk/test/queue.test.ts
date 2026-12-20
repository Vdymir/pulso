import { describe, expect, it } from "bun:test";
import { PersistentQueue } from "../src/queue.js";
import type { SendResult } from "../src/transport.js";
import { createWriter, memoryStorage } from "../src/storage.js";

type Item = { id: string };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A queue whose posts stay pending until the test answers them. */
const controlledQueue = () => {
  const storage = memoryStorage();
  const posts: { ids: string; keepalive: boolean; answer: (r: SendResult) => void }[] = [];
  const inFlight = new Map<string, number>();
  let maxInFlight = 0;
  const queue = new PersistentQueue<Item>({
    storage,
    writer: createWriter(storage, () => undefined),
    key: "q",
    emergencyKey: "q:emergency",
    maxItems: 100,
    batchSize: 2,
    flushDelayMs: 60_000,
    persistDelayMs: 60_000,
    retryBaseMs: 60_000,
    retryMaxMs: 60_000,
    keepaliveMaxBytes: 60_000,
    send: (batch, keepalive) =>
      new Promise<SendResult>((resolve) => {
        for (const e of batch) {
          inFlight.set(e.id, (inFlight.get(e.id) ?? 0) + 1);
          maxInFlight = Math.max(maxInFlight, inFlight.get(e.id) ?? 0);
        }
        posts.push({
          ids: batch.map((e) => e.id).join(","),
          keepalive,
          answer: (r) => {
            for (const e of batch) inFlight.set(e.id, (inFlight.get(e.id) ?? 1) - 1);
            resolve(r);
          },
        });
      }),
    log: () => undefined,
  });
  const answer = (ids: string, result: SendResult) => posts.find((p) => p.ids === ids)?.answer(result);
  return { queue, posts, answer, maxInFlight: () => maxInFlight };
};

describe("PersistentQueue sending", () => {
  // Found by model checking the queue with TLA-ts: keepalive[a,b] gets a 422, so it retries a alone;
  // meanwhile the normal flush sends [b,c]. When a is answered, the 1-by-1 retry used to post b again.
  it("never posts an event that another flush is already sending", async () => {
    const { queue, posts, answer, maxInFlight } = controlledQueue();
    await queue.load();
    for (const id of ["a", "b", "c"]) queue.push({ id });
    const keepalive = queue.flush(true);
    await tick();
    answer("a,b", "invalid");
    await tick();
    const normal = queue.flush();
    await tick();
    expect(posts.map((p) => `${p.keepalive ? "keepalive" : "normal"}[${p.ids}]`)).toEqual([
      "keepalive[a,b]",
      "keepalive[a]",
      "normal[b,c]",
    ]);
    answer("a", "invalid");
    await tick();
    expect(posts).toHaveLength(3);
    expect(maxInFlight()).toBe(1);
    answer("b,c", "sent");
    await Promise.all([normal, keepalive]);
    expect(queue.size).toBe(0);
  });
});
