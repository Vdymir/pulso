// The thread that writes the telemetry. See telemetry-writer.ts.
import { Effect } from "effect";
import { openDb } from "./db.ts";
import { createDisk } from "./disk.ts";
import { createTelemetryEngine, TelemetryDown, type TelemetryEngine, type TelemetryResult } from "./telemetry-engine.ts";
import type { FromWorker, ToWorker } from "./telemetry-writer.ts";
import { nowMillis } from "./util.ts";

declare const self: Worker;

/** How often it looks at the size of the WAL, and says how far the move got. */
const LOOK_MS = 1_000;

const answer = (message: FromWorker) => self.postMessage(message);
type Running = { id: number; steps: Generator<void, TelemetryResult> };
const running: Running[] = [];
let engine: TelemetryEngine | undefined;
let turning = false;
let looked = 0;
let said = "";
/** When the next part of the move may go, or null when nothing is left to move. */
let moveAt: number | null = 0;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const look = (current: TelemetryEngine) => {
  if (performance.now() - looked < LOOK_MS) return;
  looked = performance.now();
  current.tidy();
  tell(current);
};
const tell = (current: TelemetryEngine) => {
  const state = current.state();
  const text = JSON.stringify(state);
  if (text === said) return;
  said = text;
  answer({ kind: "state", state });
};

const move = (current: TelemetryEngine) => {
  if (moveAt === null || performance.now() < moveAt) return;
  try {
    const rest = current.move();
    moveAt = rest === null ? null : performance.now() + rest;
  } catch (error) {
    if (!(error instanceof TelemetryDown)) Effect.runSync(Effect.logError("Moving the telemetry failed", error));
    moveAt = performance.now() + 10_000;
  }
  if (moveAt === null) tell(current);
};

/** One step of each job, so that a long one never leaves the others waiting. Between two rounds new jobs come in. */
const turn = () => {
  turning = false;
  const current = engine;
  if (!current) return;
  for (const job of [...running]) {
    try {
      const step = job.steps.next();
      if (!step.done) continue;
      answer({ kind: "done", id: job.id, result: step.value });
    } catch (error) {
      if (error instanceof TelemetryDown)
        answer({ kind: "down", id: job.id, problem: error.problem, message: messageOf(error.cause ?? error) });
      else answer({ kind: "broke", id: job.id, message: messageOf(error) });
      tell(current);
    }
    running.splice(running.indexOf(job), 1);
    if (running.length === 0) tell(current);
  }
  move(current);
  look(current);
  again();
};
const again = () => {
  if (turning || (running.length === 0 && moveAt === null)) return;
  turning = true;
  if (running.length > 0) setImmediate(turn);
  // @effect-diagnostics-next-line globalTimers:off -- the worker is plain callbacks, with no fiber to sleep in.
  else setTimeout(turn, Math.max(0, (moveAt ?? 0) - performance.now()));
};

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.kind === "start") {
    const { dbPath, path, backend, backendLogs, reserveBytes } = data.options;
    const disk = createDisk({ database: dbPath, telemetry: path, reserveBytes });
    engine = createTelemetryEngine({
      // The server opened it before, so this only prepares a connection. The move needs one that writes.
      main: openDb(dbPath),
      path,
      backend,
      backendLogs,
      now: nowMillis,
      hasRoom: () => disk.stage() === "ok" || disk.stage() === "errors_only",
    });
    try {
      engine.open();
    } catch {
      // The state says why, and the next job tries again.
    }
    tell(engine);
  } else if (engine) running.push({ id: data.id, steps: engine.run(data.job) });
  again();
};
