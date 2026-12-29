// Validators of service incidents and maintenance (protocol/service-incidents.md). protocol/generate.mjs derives the
// JSON Schemas.
import { z } from "zod";
import { reasonSchema } from "./monitor-reasons.ts";

const HOUR = 3_600_000;
export const INCIDENT_LIMITS = {
  /** A fall this soon after the monitor recovered goes on with the same incident. */
  reopenMs: 30 * 60_000,
  /** Without a conclusive result for this long, or three intervals if that is more, nobody knows how it ended. */
  lostMs: 24 * HOUR,
  /** Incidents that ended, by app. */
  kept: 2_000,
  notes: 20,
  noteLength: 500,
  /** Entries of the timeline that are not notes. */
  changes: 60,
  page: 100,
  /** Windows that did not end yet, by app. */
  windows: 100,
  windowMs: 14 * 24 * HOUR,
  /** How far ahead a window may start. */
  aheadMs: 365 * 24 * HOUR,
  endedWindows: 50,
} as const;

const time = z.int().min(0);
const count = z.int().min(0);
const id = z.string().min(1).max(100);
const name = z.string().max(200);

/** Written by people, and shown as text everywhere: without control characters, nor the ones that reorder a line. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^(?:[^\p{Cc}\p{Bidi_Control}]|[\n\t])*$/u, "Control characters are not allowed");

export const serviceIncidentNoteSchema = z.strictObject({ text: text(INCIDENT_LIMITS.noteLength) });

const windowNote = text(200).nullable().default(null);
/** Exactly one of `serviceId`, with all its monitors, and `monitorId`. `startsAt` null is now. */
export const maintenanceWindowSchema = z
  .strictObject({
    serviceId: id.nullable().default(null),
    monitorId: id.nullable().default(null),
    /** Unix milliseconds. */
    startsAt: time.nullable().default(null),
    endsAt: time,
    note: windowNote,
  })
  .refine((w) => (w.serviceId === null) !== (w.monitorId === null), {
    path: ["serviceId"],
    message: "Choose a service or a monitor",
  });
export type MaintenanceInput = z.output<typeof maintenanceWindowSchema>;

/** Replaces the times and the note of a window. `revision` is the one that was read, so that no change is lost. */
export const maintenanceChangeSchema = z.strictObject({
  startsAt: time,
  endsAt: time,
  note: windowNote,
  revision: z.int().min(1),
});
export type MaintenanceChange = z.output<typeof maintenanceChangeSchema>;

const windowViewSchema = z.object({
  id,
  state: z.enum(["planned", "active", "ended"]),
  /** Null when the window is of a whole service. */
  monitor: z.object({ id, name }).nullable(),
  service: z.object({ id, name, environment: name }),
  startsAt: time,
  endsAt: time,
  note: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: time,
  updatedAt: time,
  revision: count,
});
export type MaintenanceView = z.infer<typeof windowViewSchema>;
/** What GET /api/apps/:appId/maintenance answers: what goes on and what is planned, and the last windows that ended. */
export const maintenanceSchema = z.object({ windows: z.array(windowViewSchema) });

const incidentSchema = z.object({
  id,
  /** `down` while checks say so, `unknown` while it is open and nobody can tell, and `ended`. */
  state: z.enum(["down", "unknown", "ended"]),
  /** Null once the monitor, or the service, was deleted. */
  monitorId: id.nullable(),
  serviceId: id.nullable(),
  monitor: name,
  service: name,
  environment: name,
  /** The first failure in a row. */
  startedAt: time,
  /** False when that failure was not kept: it began then or before. */
  startedExact: z.boolean(),
  /** When there were enough failures in a row. */
  detectedAt: time,
  /** The last check that went well before it, if it was kept. */
  lastOkAt: time.nullable(),
  lastFailureAt: time,
  /** The first success in a row, or the last failure when nobody saw it recover. */
  endedAt: time.nullable(),
  endReason: z.enum(["recovered", "paused", "target_changed", "deleted", "unobserved"]).nullable(),
  /** Time that checks saw it down. Without what follows. */
  downMs: count,
  /** Time up between two falls of the same incident. */
  upMs: count,
  /** Time that nobody looked. It is neither up nor down. */
  unobservedMs: count,
  reopened: count,
  /** Failed checks, by reason. */
  failures: count,
  reasons: z.partialRecord(reasonSchema, count),
  first: z.object({ reason: reasonSchema.nullable(), status: count.nullable() }),
  last: z.object({ reason: reasonSchema.nullable(), status: count.nullable() }),
  /** Whether it began during a maintenance window. */
  inMaintenance: z.boolean(),
  acknowledged: z.object({ at: time, by: z.string() }).nullable(),
});
export type ServiceIncident = z.infer<typeof incidentSchema>;

/** What GET /api/apps/:appId/service-incidents answers, the open ones first and then the newest. */
export const serviceIncidentsSchema = z.object({
  /** How many are open in the whole app, whatever the filter. */
  open: count,
  incidents: z.array(incidentSchema).max(INCIDENT_LIMITS.page),
  /** For `before`, to read the ones that ended earlier. */
  next: z.string().nullable(),
});

const timelineSchema = z.object({
  id: count,
  at: time,
  kind: z.enum(["recovered", "reopened", "unobserved", "ended", "acknowledged", "unacknowledged", "note"]),
  /** Who did it. Null for what Pulso saw. */
  by: z.string().nullable(),
  /** The text of a `note`. */
  text: z.string().optional(),
  /** When the time that nobody looked began, for `unobserved`. It ends at `at`. */
  from: time.optional(),
});
export type TimelineEntry = z.infer<typeof timelineSchema>;

/** What GET /api/apps/:appId/service-incidents/:id answers. */
export const serviceIncidentSchema = z.object({
  incident: incidentSchema,
  /** Oldest first. */
  timeline: z.array(timelineSchema),
  /** The windows that covered some of it. */
  maintenance: z.array(windowViewSchema),
  /** What each destination was told last. */
  notices: z.array(
    z.object({
      ruleId: id,
      destination: z.string(),
      stage: z.enum(["down", "recovered", "ended"]),
      at: time,
      reminders: count,
      /** `sent` when a notice that it was down arrived there. */
      down: z.enum(["pending", "sent", "failed"]),
    }),
  ),
});
export type ServiceIncidentDetail = z.infer<typeof serviceIncidentSchema>;
