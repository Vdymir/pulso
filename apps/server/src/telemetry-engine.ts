// Everything that writes the file of the telemetry, as jobs that pause. The server runs them in a thread of their own
// (telemetry-worker.ts), and the tests in the same one (telemetry-writer.ts). Both go through here, so they do the same.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the size of the WAL, in a worker without an Effect runtime.
import { statSync } from "node:fs";
import { createBackendCredentials, type Sender } from "./backend-credentials.ts";
import type { Came } from "./backend-intake.ts";
import type { BackendConfig, LogConfig } from "./backend-limits.ts";
import { type AppSpanRef, createBackendLinks } from "./backend-links.ts";
import { createBackendLogLinks } from "./backend-log-links.ts";
import { createLogStore, eraseBackendLogs, forgetRequests } from "./backend-logs.ts";
import type { Signal } from "./backend-signals.ts";
import { createSpanStore, eraseBackendTraces } from "./backend-traces.ts";
import { type DB, giveBack } from "./db.ts";
import { Malformed } from "./otlp-common.ts";
import { type LogsRequest, readLogsRequest } from "./otlp-logs.ts";
import { readTraceRequest } from "./otlp-traces.ts";
import { openTelemetry, problemOf, type TelemetryProblem } from "./telemetry-file.ts";
import { hasOldTelemetry, leftToMove, moveTelemetry } from "./telemetry-move.ts";

export type TelemetryJob =
  | {
      readonly kind: "store";
      readonly signal: Signal;
      readonly sender: Sender;
      /** The request, without compression. */
      readonly body: Uint8Array;
      /** Extra names that the app chose to redact. */
      readonly redacted: readonly string[];
      /** The disk has little room, and only errors may take it. */
      readonly errorsOnly: boolean;
    }
  | { readonly kind: "unlink"; readonly appId: string; readonly refs: readonly AppSpanRef[] }
  | { readonly kind: "erase_app"; readonly appId: string }
  | { readonly kind: "sweep" };

/** What came of a job. Only the ones that store have more to say than how much they did. */
export interface TelemetryResult {
  /** Why the body cannot be read. */
  readonly malformed?: string;
  /** Records in the request. */
  readonly records?: number;
  /** Null when the credential was revoked, or may no longer write this, meanwhile. */
  readonly stored?: Came<string> | null;
  readonly deleted?: number;
}
export interface TelemetryState {
  readonly problem: TelemetryProblem | null;
  /** Spans and logs that an earlier version left in the main database and are still on their way, or null. */
  readonly moving: number | null;
}

/** Nothing can be written now. `problem` says why. */
export class TelemetryDown extends Error {
  readonly problem: TelemetryProblem;
  constructor(problem: TelemetryProblem, options?: ErrorOptions) {
    super(`The telemetry is not available: ${problem}`, options);
    this.problem = problem;
  }
}

export interface EngineOptions {
  /** The main database. Only the move writes there. */
  readonly main: DB;
  readonly path: string;
  readonly backend: BackendConfig;
  readonly backendLogs: LogConfig;
  readonly now: () => number;
  /** Whether the disk has room for what is moved. */
  readonly hasRoom?: () => boolean;
}

const HASH_CHUNK = 1_048_576;
/** Reads the logs, and hashes the bytes of their request, which is what tells one that is sent again. */
const readLogs = function* (body: Uint8Array): Generator<void, LogsRequest & { readonly hash: Uint8Array }> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (let from = 0; from < body.byteLength; from += HASH_CHUNK) {
    hasher.update(body.subarray(from, from + HASH_CHUNK));
    yield;
  }
  return { ...(yield* readLogsRequest(body)), hash: hasher.digest().subarray(0, 16) };
};

/** How long a file that could not be opened, or is damaged, is left alone. */
const RETRY_MS = 10_000;
/** A WAL over this size waits for whoever is reading, and begins again. Without it, constant searches would let it grow. */
const LARGE_WAL = 128 * 1_048_576;

export const createTelemetryEngine = ({ main, path, backend, backendLogs, now, hasRoom = () => true }: EngineOptions) => {
  const credentials = createBackendCredentials(main, now);
  const build = (db: DB) => ({
    db,
    spans: createSpanStore(db, { config: backend, credentials, now }),
    logs: createLogStore(db, { config: backendLogs, credentials, now }),
    links: createBackendLinks(db),
    logLinks: createBackendLogLinks(db, {
      now,
      mayCome: (appId) => credentials.list(appId).some((c) => c.signals.includes("logs")),
    }),
  });
  let file: ReturnType<typeof build> | null = null;
  let problem: TelemetryProblem | null = null;
  let triedAt = Number.NEGATIVE_INFINITY;
  let moving = hasOldTelemetry(main);
  let move: Generator<number, void> | null = null;

  const close = () => {
    move = null;
    try {
      file?.db.close();
    } catch {
      // It is damaged, and nobody uses it any more.
    }
    file = null;
  };
  const fail = (error: unknown): never => {
    if (error instanceof TelemetryDown) throw error;
    const found = problemOf(error);
    if (found === null) throw error;
    problem = found;
    if (found !== "locked" && found !== "disk_full") {
      close();
      triedAt = performance.now();
    }
    throw new TelemetryDown(found, { cause: error });
  };
  const open = () => {
    if (file) return file;
    if (performance.now() - triedAt < RETRY_MS) throw new TelemetryDown(problem ?? "failed");
    triedAt = performance.now();
    try {
      const db = openTelemetry(path);
      try {
        file = build(db);
      } catch (error) {
        db.close();
        throw error;
      }
      // The first part goes now, before anything new is stored.
      if (moving) {
        move = moveTelemetry(main, db, hasRoom);
        step();
      }
      if (problem !== "corrupt") problem = null;
      return file;
    } catch (error) {
      problem = problemOf(error) ?? "failed";
      close();
      throw new TelemetryDown(problem, { cause: error });
    }
  };
  /** The next part of the move. Answers how long to rest, or null when there is nothing left. */
  const step = (): number | null => {
    if (!move) return null;
    const { done, value } = move.next();
    if (!done) return value;
    move = null;
    moving = false;
    return null;
  };

  const work = function* (job: TelemetryJob): Generator<void, TelemetryResult> {
    const { db, spans, logs, links, logLinks } = open();
    if (moving && job.kind !== "store") throw new TelemetryDown("moving");
    switch (job.kind) {
      case "store": {
        const { sender, body, redacted, errorsOnly } = job;
        try {
          if (job.signal === "traces") {
            const request = yield* readTraceRequest(body);
            return { records: request.spans, stored: yield* spans.store(sender, request, redacted) };
          }
          const request = yield* readLogs(body);
          return {
            records: request.logs,
            stored: yield* logs.store(sender, request, { hash: request.hash, redacted, errorsOnly }),
          };
        } catch (error) {
          if (error instanceof Malformed) return { malformed: error.message };
          throw error;
        }
      }
      case "unlink":
        yield* links.unlink(job.appId, job.refs);
        yield* logLinks.unlink(
          job.appId,
          job.refs.map((ref) => ref.traceId),
        );
        return {};
      case "erase_app":
        yield* eraseBackendTraces(db, job.appId);
        yield* eraseBackendLogs(db, job.appId);
        forgetRequests(db, credentials.exists);
        yield* giveBack(db);
        return {};
      case "sweep": {
        forgetRequests(db, credentials.exists);
        const deleted = (yield* spans.sweep()) + (yield* logs.sweep());
        yield* giveBack(db);
        return { deleted };
      }
    }
  };

  return {
    /** Opens the file, and begins to move what an earlier version left. */
    open: () => void open(),
    /** Throws `TelemetryDown` when the file cannot be used. */
    run: function* (job: TelemetryJob): Generator<void, TelemetryResult> {
      try {
        const result = yield* work(job);
        // It was read and written, whatever went wrong before.
        problem = null;
        return result;
      } catch (error) {
        return fail(error);
      }
    },
    move: (): number | null => {
      if (moving && !file) open();
      try {
        return step();
      } catch (error) {
        return fail(error);
      }
    },
    state: (): TelemetryState => ({ problem, moving: moving ? leftToMove(main) : null }),
    /** Keeps the WAL from growing without an end. It may wait for the readers. */
    tidy: () => {
      if (file && (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0) > LARGE_WAL)
        file.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    },
    db: () => file?.db ?? null,
    close,
  };
};
export type TelemetryEngine = ReturnType<typeof createTelemetryEngine>;
