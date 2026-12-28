// The representative occurrences of an issue (protocol/issue-diagnostic.md). A field that is not here never leaves.
import { z } from "zod";
import {
  context,
  count,
  declaredSchema,
  id,
  issueSchema,
  occurrenceSchema,
  scalar,
  text,
  time,
  trustSchema,
} from "./issue-diagnostic-schemas.ts";

export const OCCURRENCES_FORMAT = "pulso.issue-occurrences";
/** Grows when a field is removed or changes meaning. New fields keep it. */
export const OCCURRENCES_VERSION = 1;
export const OCCURRENCES_MAX = 10;
/** The most a list can weigh, as UTF-8 JSON. */
export const OCCURRENCES_MAX_BYTES = 32 * 1024;

export const issueOccurrencesSchema = z.object({
  format: z.literal(OCCURRENCES_FORMAT),
  version: z.literal(OCCURRENCES_VERSION),
  generatedAt: time,
  app: z.object({ id }),
  trust: trustSchema,
  facts: z.object({
    issue: issueSchema,
    /** The occurrences that are still kept, and in how many groups they are. */
    keptEvents: count,
    groups: count,
    occurrences: z
      .array(
        occurrenceSchema.extend({
          message: text(500),
          /** Why Pulso chose it. */
          chosenAs: z.array(z.enum(["latest", "oldest_kept", "group"])).min(1),
          /** The occurrences like it: same platform, version, OTA update and `fatal`. */
          group: z.object({
            platform: context,
            appVersion: context,
            updateId: context,
            fatal: z.boolean(),
            events: count,
            users: count,
            firstSeen: time,
            lastSeen: time,
          }),
          /** Whether it was reported within a session, which requests and traces need to be found. */
          inSession: z.boolean(),
          device: z.record(z.string(), scalar),
          release: declaredSchema,
        }),
      )
      .max(OCCURRENCES_MAX),
  }),
  handling: z.object({
    deleteAfter: time,
    maxBytes: z.number().int(),
    /** JSON pointers to what was cut to fit. */
    truncated: z.array(text(200)),
  }),
});

export type IssueOccurrences = z.infer<typeof issueOccurrencesSchema>;
