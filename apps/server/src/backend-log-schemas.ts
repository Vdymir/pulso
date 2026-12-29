// What the routes about the logs of the backends take and answer (protocol/backend-logs.md).
import { z } from "zod";
import { LEVELS, LOG_LIMITS } from "./backend-log-levels.ts";
import { REFUSALS } from "./backend-signals.ts";

/** Why a log is not stored although the rest of its request is. */
export const LOG_REJECTIONS = [
  "too_old",
  "no_service",
  "invalid_service",
  "other_service",
  "other_environment",
  "too_many_services",
  "too_many_logs",
  "storage_full",
  "disk_full",
] as const;
export type LogRejection = (typeof LOG_REJECTIONS)[number];

const count = z.int().min(0);
const time = z.int().min(0);
const level = z.enum(LEVELS);

export const backendLogTelemetrySchema = z.object({
  /** False when whoever runs the server turned the reception of logs off. */
  enabled: z.boolean(),
  /** Those that may write logs. */
  credentials: count,
  retentionDays: count,
  limits: z.object({
    logsPerMinute: z.object({ server: count, app: count, credential: count }),
    logsPerRequest: count,
    services: count,
    messagesPerService: count,
  }),
  /** With `errors_only` there is place for nothing under `error`, and with `full` for nothing at all. Sizes are estimates. */
  storage: z.object({
    state: z.enum(["ok", "nearly_full", "errors_only", "full"]),
    bytes: count,
    serverBytes: count,
    maxBytes: count,
  }),
  lastAcceptedAt: time.nullable(),
  lastProblemAt: time.nullable(),
  /** The last 7 days of UTC, today included. */
  week: z.object({
    requests: count,
    /** Logs that are stored, or were already there because their request came twice. */
    accepted: count,
    repeated: count,
    rejected: z.partialRecord(z.enum(LOG_REJECTIONS), count),
    refused: z.partialRecord(z.enum(REFUSALS), count),
    /** Logs under the level of their credential, by their own. `unspecified` counts as `info`. */
    filtered: z.partialRecord(z.enum([...LEVELS, "unspecified"]), count),
  }),
  sources: z.array(
    z.object({
      environment: z.string(),
      service: z.string(),
      logs: count,
      /** Different ones, without their variable parts. */
      messages: count,
      firstSeenAt: time,
      lastSeenAt: time,
    }),
  ),
});
export type BackendLogTelemetry = z.infer<typeof backendLogTelemetrySchema>;

/** What a log and a group of them say. All of it comes from other programs. */
const said = {
  service: z.string(),
  environment: z.string(),
  /** Of a group, the most severe one. */
  level,
  logger: z.string().nullable(),
  event: z.string().nullable(),
  errorType: z.string().nullable(),
  /** Null when there was no text, or it is not kept. */
  message: z.string().nullable(),
};

export const backendLogsSchema = z.object({
  from: time,
  to: time,
  /** When there was more to read than one answer may, only the logs from here on were looked at. Go on with `next`. */
  searchedFrom: time.nullable(),
  /** What gives the older ones, as `cursor`. Null when the whole period was read. */
  next: z.string().nullable(),
  logs: z
    .array(
      z.object({
        id: z.string(),
        at: time,
        /** `observed` and `received` when the log had no time, or one from the future. */
        timeSource: z.enum(["log", "observed", "received"]),
        ...said,
        /** From 1 to 24, as OpenTelemetry counts them. */
        severity: z.int().min(1).max(24),
        /** `template` when `message` has its variable parts removed. */
        messageKind: z.enum(["template", "message"]).nullable(),
        /** The one of the similar ones. */
        group: z.string(),
        version: z.string().nullable(),
        traceId: z.string().nullable(),
        spanId: z.string().nullable(),
      }),
    )
    .max(LOG_LIMITS.mostListed),
});
export type BackendLogList = z.infer<typeof backendLogsSchema>;

export const backendLogGroupsSchema = z.object({
  from: time,
  to: time,
  /** When there were too many logs to count, only those from here on do. */
  onlyFrom: time.nullable(),
  omittedGroups: count,
  /** The most common ones first. `message` never has the variable parts. */
  groups: z.array(z.object({ group: z.string(), ...said, logs: count, firstAt: time, lastAt: time })).max(LOG_LIMITS.shownGroups),
});
export type BackendLogGroups = z.infer<typeof backendLogGroupsSchema>;

const name = z.string().min(1).max(200);
const integer = z.string().regex(/^\d{1,15}$/);
/** Filters, as query parameters. Times are Unix milliseconds. */
const filters = {
  environment: name.optional(),
  service: name.optional(),
  /** This level and the ones over it. */
  level: level.optional(),
  /** Every word has to be somewhere in the message, the logger, the event or the type of the error. */
  text: z
    .string()
    .trim()
    .min(1)
    .max(LOG_LIMITS.searchChars)
    .refine((text) => text.split(/\s+/).length <= LOG_LIMITS.searchWords, `At most ${LOG_LIMITS.searchWords} words`)
    .optional(),
  from: z.coerce.number().int().min(0).max(8.64e15).optional(),
  to: z.coerce.number().int().min(0).max(8.64e15).optional(),
};
export const backendLogQuerySchema = z.strictObject({
  ...filters,
  trace: z
    .string()
    .regex(/^[0-9a-f]{32}$/i)
    .toLowerCase()
    .optional(),
  group: integer.optional(),
  cursor: z
    .string()
    .regex(/^\d{1,17}\.\d{1,15}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(LOG_LIMITS.mostListed).default(LOG_LIMITS.listed),
});
export type BackendLogQuery = z.infer<typeof backendLogQuerySchema>;
export const backendLogGroupQuerySchema = z.strictObject(filters);
export type BackendLogGroupQuery = z.infer<typeof backendLogGroupQuerySchema>;
