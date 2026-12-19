import { z } from "zod";
import { eventSchema, batchSchema, feedbackSchema } from "./ingest.ts";

export const sdkSchema = z.object({
  name: z
    .string()
    .regex(/^pulso-[a-z0-9-]+$/)
    .max(64),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+([-+][a-zA-Z0-9.-]+)?$/)
    .max(64),
  language: z.string().min(1).max(32),
  protocol: z.literal(1),
});

export const contracts = {
  event: eventSchema,
  batch: batchSchema.extend({ sdk: sdkSchema.optional(), events: z.array(eventSchema).max(200) }),
  flags: z.object({ context: z.record(z.string(), z.string()).optional(), etag: z.string().optional() }),
  feedback: feedbackSchema,
  sdk: sdkSchema,
};

export const schemas = Object.fromEntries(
  Object.entries(contracts).map(([name, schema]) => [name, z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" })]),
);
