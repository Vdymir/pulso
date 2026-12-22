import type { Principal } from "./access.ts";

/**
 * Dashboard queries in worker threads. SQLite runs a query on the thread that asks for it, so a report over
 * millions of events would hold back every SDK that is sending data at that moment. Routes marked `heavy` in
 * app.ts are answered by a worker with its own read-only connection. In WAL mode it reads while the server writes,
 * and sees everything committed before the query began.
 */

/** A request that already passed authentication and limits. Everything in it can be copied to another thread. */
export interface HeavyRequest {
  readonly method: string;
  /** The registered path, such as /api/apps/:appId/overview. */
  readonly route: string;
  readonly url: string;
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly principal: Principal | null;
  readonly body: Uint8Array;
}

export interface HeavyResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
}

export interface QueryRunner {
  /** Rejects when the query fails. An aborted request that has not started never runs. */
  run(request: HeavyRequest, signal?: AbortSignal): Promise<HeavyResponse>;
}

export interface QueryWorkerOptions {
  readonly dbPath: string;
  readonly publicUrl: string;
}
export type QueryJob = { readonly options: QueryWorkerOptions; readonly request: HeavyRequest };
export type QueryResult = { ok: true; response: HeavyResponse } | { ok: false; message: string };

/** Enough for one slow report not to hold back the next screen, without taking the whole machine. */
const WORKERS = 2;

/** Workers start with the first query that finds none free, so a server nobody is looking at has none. */
export const createQueryPool = (options: QueryWorkerOptions, size = WORKERS) => {
  type Job = { request: HeavyRequest; resolve: (response: HeavyResponse) => void; reject: (error: Error) => void };
  const queue: Job[] = [];
  const idle: Worker[] = [];
  const all = new Set<Worker>();

  const start = (worker: Worker, job: Job) => {
    worker.onmessage = (event: MessageEvent<QueryResult>) => {
      if (event.data.ok) job.resolve(event.data.response);
      else job.reject(new Error(event.data.message));
      const next = queue.shift();
      if (next) start(worker, next);
      else idle.push(worker);
    };
    // The worker itself broke. Its query fails and the next one gets a new worker.
    worker.onerror = (event) => {
      all.delete(worker);
      worker.terminate();
      job.reject(new Error(event.message || "The query worker stopped"));
      const next = queue.shift();
      if (next) start(spawn(), next);
    };
    worker.postMessage({ options, request: job.request } satisfies QueryJob);
  };
  const spawn = () => {
    const worker = new Worker(new URL("./query-worker.ts", import.meta.url));
    all.add(worker);
    return worker;
  };

  const run: QueryRunner["run"] = (request, signal) =>
    new Promise((resolve, reject) => {
      const job: Job = { request, resolve, reject };
      const free = idle.pop();
      if (free) return start(free, job);
      if (all.size < size) return start(spawn(), job);
      queue.push(job);
      signal?.addEventListener("abort", () => {
        const at = queue.indexOf(job);
        if (at === -1) return;
        queue.splice(at, 1);
        reject(new Error("The request was cancelled"));
      });
    });

  const close = () => {
    for (const worker of all) worker.terminate();
    all.clear();
    idle.length = 0;
    for (const job of queue.splice(0)) job.reject(new Error("The server is stopping"));
  };

  return { run, close, workers: () => all.size };
};
