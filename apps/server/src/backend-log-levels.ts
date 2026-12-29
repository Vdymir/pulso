// The levels of a log, what may stay of its text and how much of all that there may be. Other files of the logs build on it.

/** The ranges of SeverityNumber in OpenTelemetry, from the least to the most severe, with the number where each begins. */
export const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export type Level = (typeof LEVELS)[number];
const FIRST = { trace: 1, debug: 5, info: 9, warn: 13, error: 17, fatal: 21 } as const satisfies Record<Level, number>;
export const firstOf = (level: Level) => FIRST[level];
export const levelOf = (severity: number): Level => LEVELS.findLast((level) => severity >= FIRST[level]) ?? "trace";

/**
 * What stays of the text of a log: nothing, the text without its variable parts, or all of it after cleaning. The last one
 * is what may have personal data, so somebody has to choose it.
 */
export const LOG_TEXTS = ["none", "template", "message"] as const;
export type LogText = (typeof LOG_TEXTS)[number];

/** Most servers write many times more `info` than all the rest, and nobody looks for it after an incident. */
export const DEFAULT_LOG_SETTINGS: { minLevel: Level; text: LogText } = { minLevel: "warn", text: "template" };

export const LOG_LIMITS = {
  /** Services and environments of one app that may send logs. */
  sourcesPerApp: 50,
  /** Different messages of one service. Those under `error` may only take half, and what does not fit shares one. */
  groupsPerSource: 1_000,
  defaultLogsPerMinute: 300_000,
  defaultDays: 3,
  defaultMegabytes: 1_024,
  /** The last part of the space is only for `error` and `fatal`. */
  errorsOnlyFrom: 0.9,
  /** A request that comes again is known for this long. */
  repeatMs: 60 * 60_000,
  listed: 50,
  mostListed: 100,
  shownGroups: 100,
  /** Logs that a page of the search or the groups look at, the newest ones. */
  scanned: 500_000,
  /** And for about how long. */
  scanMs: 1_500,
  searchChars: 100,
  searchWords: 8,
} as const;
