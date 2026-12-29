import type { Principal } from "./access.ts";
import type { BackendConfig, LogConfig } from "./backend-limits.ts";

/**
 * Dashboard queries in worker threads. SQLite runs a query on the thread that asks for it, so a report over
 * millions of events would hold back every SDK that is sending data at that moment. Routes marked `heavy` in
 * routes/ are answered by a worker with its own read-only connection. In WAL mode it reads while the server writes,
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
  /** The file of the telemetry of the backends. */
  readonly telemetryPath?: string;
  readonly publicUrl: string;
  /** Only to check that the files of an update are there. */
  readonly otaDir?: string;
  readonly monitorHistoryDays?: number;
  readonly backend?: BackendConfig;
  readonly backendLogs?: LogConfig;
}
export type QueryJob = { readonly options: QueryWorkerOptions; readonly request: HeavyRequest };
export type QueryResult = { ok: true; response: HeavyResponse } | { ok: false; message: string };

/** Enough for one slow report not to hold back the next screen, without taking the whole machine. */
const WORKERS = 2;
/** A worker that has had nothing to do for this long stops, which gives its memory back. */
const IDLE_MS = 5 * 60_000;

/** Workers start with the first query that finds none free, so a server nobody is looking at has none. */
export const createQueryPool = (options: QueryWorkerOptions, size = WORKERS, idleMs = IDLE_MS) => {
  type Job = { request: HeavyRequest; resolve: (response: HeavyResponse) => void; reject: (error: Error) => void };
  const queue: Job[] = [];
  const idle: Worker[] = [];
  const all = new Set<Worker>();
  const timers = new Map<Worker, ReturnType<typeof setTimeout>>();

  const rest = (worker: Worker) => {
    idle.push(worker);
    // @effect-diagnostics-next-line globalTimers:off -- the pool is plain callbacks, with no fiber to sleep in.
    const timer = setTimeout(() => {
      timers.delete(worker);
      idle.splice(idle.indexOf(worker), 1);
      all.delete(worker);
      worker.terminate();
    }, idleMs);
    timer.unref();
    timers.set(worker, timer);
  };

  const start = (worker: Worker, job: Job) => {
    clearTimeout(timers.get(worker));
    timers.delete(worker);
    worker.onmessage = (event: MessageEvent<QueryResult>) => {
      if (event.data.ok) job.resolve(event.data.response);
      else job.reject(new Error(event.data.message));
      const next = queue.shift();
      if (next) start(worker, next);
      else rest(worker);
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
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const worker of all) worker.terminate();
    all.clear();
    idle.length = 0;
    for (const job of queue.splice(0)) job.reject(new Error("The server is stopping"));
  };

  return { run, close, workers: () => all.size };
};
