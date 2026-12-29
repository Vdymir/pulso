// Who writes the file of the telemetry. SQLite takes one writer at a time and answers on the thread that asks, so storing spans,
// deleting the old ones and giving back their space would all hold back the apps. The server leaves it to a thread with its own
// file, which shares neither the lock nor the thread (docs/storage.md has the measurements). Tests do it in the same thread.
import { Data, Effect } from "effect";
import type { DB } from "./db.ts";
import type { BackendConfig, LogConfig } from "./backend-limits.ts";
import {
  createTelemetryEngine,
  type EngineOptions,
  TelemetryDown,
  type TelemetryJob,
  type TelemetryResult,
  type TelemetryState,
} from "./telemetry-engine.ts";
import type { TelemetryProblem } from "./telemetry-file.ts";

export class TelemetryUnavailable extends Data.TaggedError("TelemetryUnavailable")<{
  readonly problem: TelemetryProblem;
  readonly cause?: unknown;
}> {}

export interface TelemetryWriter {
  readonly run: (job: TelemetryJob) => Effect.Effect<TelemetryResult, TelemetryUnavailable>;
  readonly state: () => TelemetryState;
  readonly close: () => void;
}

/** With a longer one, the move waits for something that this thread cannot bring. */
const SHORT_REST = 1_000;

/** Does the work here, and lets the server answer others at each pause. Everything is in memory with the path `:memory:`. */
export const createInlineWriter = (options: EngineOptions): TelemetryWriter & { readonly db: () => DB | null } => {
  const engine = createTelemetryEngine(options);
  const attempt = <T>(what: () => T) =>
    Effect.suspend(() => {
      try {
        return Effect.succeed(what());
      } catch (error) {
        return error instanceof TelemetryDown
          ? Effect.fail(new TelemetryUnavailable({ problem: error.problem, cause: error.cause }))
          : Effect.die(error);
      }
    });
  try {
    engine.open();
  } catch {
    // `state` says why, and the next job tries again.
  }
  return {
    run: (job) =>
      Effect.gen(function* () {
        // What an earlier version left goes first, because here nothing else would move it.
        for (let rest = yield* attempt(engine.move); rest !== null; rest = yield* attempt(engine.move)) {
          if (rest > SHORT_REST) return yield* new TelemetryUnavailable({ problem: "moving" });
          yield* Effect.yieldNow;
        }
        const steps = engine.run(job);
        for (;;) {
          const step = yield* attempt(() => steps.next());
          if (step.done) return step.value;
          yield* Effect.yieldNow;
        }
      }),
    state: engine.state,
    close: engine.close,
    db: engine.db,
  };
};

export interface WorkerOptions {
  readonly dbPath: string;
  readonly path: string;
  readonly backend: BackendConfig;
  readonly backendLogs: LogConfig;
  /** Free bytes under which nothing is moved. */
  readonly reserveBytes: number | null;
}
export type ToWorker =
  | { readonly kind: "start"; readonly options: WorkerOptions }
  | { readonly kind: "job"; readonly id: number; readonly job: TelemetryJob };
export type FromWorker =
  | { readonly kind: "done"; readonly id: number; readonly result: TelemetryResult }
  | { readonly kind: "down"; readonly id: number; readonly problem: TelemetryProblem; readonly message: string }
  /** Something that is not the fault of the file, such as an error of the code. */
  | { readonly kind: "broke"; readonly id: number; readonly message: string }
  | { readonly kind: "state"; readonly state: TelemetryState };

/** Leaves the work to a thread, which starts now and again after it breaks. */
export const createThreadWriter = (options: WorkerOptions): TelemetryWriter => {
  type Waiting = { resolve: (result: TelemetryResult) => void; reject: (error: Error) => void };
  const waiting = new Map<number, Waiting>();
  let state: TelemetryState = { problem: null, moving: null };
  let worker: Worker | null = null;
  let next = 0;
  let closed = false;

  const stop = (current: Worker) => {
    if (worker !== current) return;
    worker = null;
    current.terminate();
    state = { ...state, problem: "stopped" };
    const left = [...waiting.values()];
    waiting.clear();
    for (const { reject } of left) reject(new TelemetryDown("stopped"));
  };
  const start = () => {
    const current = new Worker(new URL("./telemetry-worker.ts", import.meta.url));
    worker = current;
    current.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (worker !== current) return;
      if (data.kind === "state") return void (state = data.state);
      const job = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.kind === "done") job?.resolve(data.result);
      else job?.reject(data.kind === "down" ? new TelemetryDown(data.problem, { cause: data.message }) : new Error(data.message));
    };
    current.onerror = () => stop(current);
    current.postMessage({ kind: "start", options } satisfies ToWorker);
    return current;
  };
  start();

  return {
    run: (job) =>
      // A job that began goes on in the thread, so whoever asked for it waits, even if its client left.
      Effect.uninterruptible(
        Effect.promise(() =>
          new Promise<TelemetryResult>((resolve, reject) => {
            if (closed) return reject(new TelemetryDown("stopped"));
            const to = worker ?? start();
            const id = next++;
            waiting.set(id, { resolve, reject });
            // The body goes to the thread without a copy. It has to be all of its buffer.
            const whole = job.kind === "store" && job.body.byteLength === job.body.buffer.byteLength;
            to.postMessage({ kind: "job", id, job } satisfies ToWorker, whole ? [job.body.buffer as ArrayBuffer] : []);
          }).catch((error: unknown) => {
            if (error instanceof TelemetryDown) return error;
            throw error;
          }),
        ).pipe(
          Effect.flatMap((result) =>
            result instanceof TelemetryDown
              ? Effect.fail(new TelemetryUnavailable({ problem: result.problem, cause: result.cause }))
              : Effect.succeed(result),
          ),
        ),
      ),
    state: () => state,
    close: () => {
      closed = true;
      if (worker) stop(worker);
    },
  };
};
