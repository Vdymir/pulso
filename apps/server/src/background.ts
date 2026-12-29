// Whether the work that nobody asks for goes on: sending alerts and checking monitors. A server that answers requests may
// have stopped doing it, and then nobody is told of anything.
/** How long each task may go without finishing a round. Longer than its slowest one, with destinations that hang. */
export const BACKGROUND_LIMITS_MS = {
  alerts: 20 * 60_000,
  service_alerts: 20 * 60_000,
  monitors: 5 * 60_000,
} as const;
export type BackgroundTask = keyof typeof BACKGROUND_LIMITS_MS;

/** `elapsed` counts milliseconds and never goes back, unlike the clock of the machine. */
export const createBackground = (elapsed: () => number = () => performance.now()) => {
  const last = new Map<BackgroundTask, number>();
  return {
    /** Counts from now on for the tasks that this process runs. */
    expect: (...tasks: BackgroundTask[]) => {
      for (const task of tasks) last.set(task, elapsed());
    },
    /** The task finished a round without failing. */
    beat: (task: BackgroundTask) => {
      if (last.has(task)) last.set(task, elapsed());
    },
    state: () => ([...last].some(([task, at]) => elapsed() - at > BACKGROUND_LIMITS_MS[task]) ? "stalled" : "ok"),
  };
};
export type Background = ReturnType<typeof createBackground>;
