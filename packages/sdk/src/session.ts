import type { Writer } from "./storage.js";
import { isRecord, randomId } from "./util.js";

export interface SessionState {
  id: string;
  startedAt: number;
  lastActivity: number;
}

const PERSIST_EVERY_MS = 5_000;

/**
 * Sessions: a session ends after `timeoutMs` without activity (or on `reset`). On the web it survives
 * reloads of the same tab, because the last activity is stored. It calls `onStart` when one starts and
 * `onProgress` (duration so far) when the app goes to the background; the server keeps the longest.
 */
export const createSessions = (opts: {
  timeoutMs: number;
  key: string;
  writer: Writer;
  clock?: () => number;
  onStart: (s: SessionState) => void;
  onProgress: (s: SessionState, durationMs: number) => void;
}) => {
  const clock = opts.clock ?? Date.now;
  const t0 = clock();
  /** Provisional until the storage is read: if a session was still alive, its ID is adopted. */
  let state: SessionState = { id: randomId(), startedAt: t0, lastActivity: t0 };
  let loaded = false;
  let lastPersist = 0;

  const persist = (force = false) => {
    if (!loaded) return;
    const t = clock();
    if (!force && t - lastPersist < PERSIST_EVERY_MS) return;
    lastPersist = t;
    void opts.writer.json(opts.key, () => state);
  };

  const start = (t: number) => {
    state = { id: randomId(), startedAt: t, lastActivity: t };
    opts.onStart(state);
    persist(true);
  };

  return {
    get id() {
      return state.id;
    },
    get state(): SessionState {
      return state;
    },
    /** Returns the provisional ID that was replaced, to fix events already queued, or null. */
    load(stored: unknown): string | null {
      loaded = true;
      const t = clock();
      if (
        isRecord(stored) &&
        typeof stored.id === "string" &&
        typeof stored.startedAt === "number" &&
        typeof stored.lastActivity === "number" &&
        t - stored.lastActivity < opts.timeoutMs
      ) {
        const provisional = state.id;
        state = { id: stored.id, startedAt: stored.startedAt, lastActivity: t };
        persist(true);
        return provisional;
      }
      opts.onStart(state);
      persist(true);
      return null;
    },
    /** Records activity and starts another session if this one expired. */
    touch() {
      const t = clock();
      if (loaded && t - state.lastActivity >= opts.timeoutMs) start(t);
      else state = { ...state, lastActivity: t };
      persist();
    },
    background() {
      state = { ...state, lastActivity: clock() };
      opts.onProgress(state, state.lastActivity - state.startedAt);
      persist(true);
    },
    foreground() {
      this.touch();
    },
    rotate() {
      start(clock());
    },
  };
};

export type Sessions = ReturnType<typeof createSessions>;
