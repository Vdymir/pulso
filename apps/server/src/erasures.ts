// Erases a person or an app from both databases.
//
// The order never changes: first the side of the backends, which is only found through the traces of the apps, and then the
// side of the apps. Everything goes a little at a time, so other requests get their turn, and each step can be done twice. What
// is not finished is written down (erasure-tables.ts), so a stop in the middle only delays it to the next start.
import { Effect } from "effect";
import type { DB } from "./db.ts";
import { TELEMETRY_USED as USED } from "./erasure-tables.ts";
import { eraseAppRows, eraseCredentials, eraseUserRows, tracesOf } from "./erase.ts";
import type { TelemetryJob, TelemetryResult } from "./telemetry-engine.ts";
import { telemetryUsed } from "./telemetry-lost.ts";
import type { TelemetryWriter } from "./telemetry-writer.ts";
import { shortId } from "./util.ts";

type Pending = { id: string; app_id: string; user_id: string | null; at: number };

export interface ErasuresOptions {
  readonly telemetry: TelemetryWriter;
  /** Deletes the files of an app that are outside the databases. */
  readonly removeFiles: (appId: string) => Effect.Effect<unknown>;
  readonly now: () => number;
}

/** Runs what pauses, and lets the server answer others at each pause. */
export const inTurns = <T>(steps: Generator<void, T>) =>
  Effect.gen(function* () {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      yield* Effect.yieldNow;
    }
  });

export const createErasures = (db: DB, { telemetry, removeFiles, now }: ErasuresOptions) => {
  const q = {
    all: db.prepare("SELECT * FROM pending_erasures ORDER BY at, id"),
    add: db.prepare("INSERT INTO pending_erasures (id, app_id, user_id, at) VALUES (?, ?, ?, ?)"),
    done: db.prepare("DELETE FROM pending_erasures WHERE id = ?"),
    used: db.prepare(`SELECT 1 FROM server_state WHERE key = '${USED}'`),
    use: db.prepare(`INSERT OR IGNORE INTO server_state (key, value) VALUES ('${USED}', '1')`),
  };
  /** The ones that a request or a sweep is doing now. */
  const running = new Set<string>();
  const begin = (appId: string, userId: string | null) => {
    const id = shortId();
    q.add.run(id, appId, userId, now());
    return id;
  };
  let used = false;
  /** Whether something may be in the file, or waits to be moved there. The thread that moves it also says so. */
  const isUsed = () => (used ||= telemetryUsed(db));
  /** Without the file there is nothing to do there, if nothing was ever in it. */
  const run = (job: TelemetryJob) =>
    telemetry
      .run(job)
      .pipe(
        Effect.catchTag("TelemetryUnavailable", (down) => (isUsed() ? Effect.fail(down) : Effect.succeed<TelemetryResult>({}))),
      );

  const userSteps = Effect.fnUntraced(function* (appId: string, userId: string) {
    for (;;) {
      const page = tracesOf(db, appId, userId);
      if (page.refs.length === 0) break;
      yield* run({ kind: "unlink", appId, refs: page.refs });
      page.forget();
      yield* Effect.yieldNow;
    }
    yield* inTurns(eraseUserRows(db, appId, userId));
  });
  const appSteps = Effect.fnUntraced(function* (appId: string) {
    // So that nothing more arrives.
    eraseCredentials(db, appId);
    const done = yield* run({ kind: "erase_app", appId }).pipe(
      Effect.as(true),
      Effect.catchTag("TelemetryUnavailable", () => Effect.succeed(false)),
    );
    yield* inTurns(eraseAppRows(db, appId));
    return done;
  });
  const hold = <A, E>(id: string, work: Effect.Effect<A, E>) =>
    Effect.sync(() => running.add(id)).pipe(Effect.andThen(work), Effect.ensuring(Effect.sync(() => running.delete(id))));

  return {
    /** Something is about to be in the file. */
    noteUse: () => {
      if (used && q.used.get() !== undefined) return;
      q.use.run();
      used = true;
    },
    /** Fails before it deletes anything when the telemetry is not available, because then nothing would tell what is theirs. */
    eraseUser: (appId: string, userId: string) =>
      Effect.suspend(() => {
        const id = begin(appId, userId);
        return hold(
          id,
          userSteps(appId, userId).pipe(
            Effect.andThen(Effect.sync(() => q.done.run(id))),
            Effect.tapErrorTag("TelemetryUnavailable", () => Effect.sync(() => q.done.run(id))),
          ),
        );
      }),
    /** Without the telemetry the app is erased all the same, and its spans and logs when the file is back. */
    eraseApp: (appId: string) =>
      Effect.suspend(() => {
        const id = begin(appId, null);
        return hold(
          id,
          appSteps(appId).pipe(
            Effect.tap(() => removeFiles(appId)),
            Effect.andThen((done) => Effect.sync(() => void (done && q.done.run(id)))),
          ),
        );
      }),
    /** Goes on with what a stop of the server, or a missing file, left in the middle. Answers how many it finished. */
    resume: Effect.gen(function* () {
      let finished = 0;
      for (const { id, app_id, user_id } of q.all.all() as Pending[]) {
        if (running.has(id)) continue;
        const work =
          user_id === null
            ? appSteps(app_id).pipe(Effect.tap(() => removeFiles(app_id)))
            : userSteps(app_id, user_id).pipe(
                Effect.as(true),
                Effect.catchTag("TelemetryUnavailable", () => Effect.succeed(false)),
              );
        if (!(yield* hold(id, work))) continue;
        q.done.run(id);
        finished++;
      }
      return finished;
    }),
    pending: () => q.all.all().length,
  };
};
export type Erasures = ReturnType<typeof createErasures>;
