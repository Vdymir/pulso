// The execution context of an event: which release, deployment, environment, build and OTA update it ran on.
// See protocol/deployment-context.md for what each field means.
import { z } from "zod";

const text = z.string().max(80);

export const contextSchema = z
  .object({
    appVersion: text,
    platform: text,
    buildNumber: text,
    updateId: text,
    runtimeVersion: text,
    channel: text,
    releaseId: text,
    deploymentId: text,
    environment: text,
  })
  .partial();

type Context = z.infer<typeof contextSchema>;

/** Columns that hold the context, beside `platform` and `app_version`. NULL means unknown. */
const FIELDS = {
  build_number: "buildNumber",
  runtime_version: "runtimeVersion",
  update_id: "updateId",
  channel: "channel",
  release_id: "releaseId",
  deployment_id: "deploymentId",
  environment: "environment",
} as const satisfies Record<string, keyof Context>;

export const CONTEXT_COLUMNS = Object.keys(FIELDS);
/** The columns as SQL, and as many placeholders. */
export const CONTEXT_SQL = CONTEXT_COLUMNS.join(", ");
export const CONTEXT_MARKS = CONTEXT_COLUMNS.map(() => "?").join(", ");

/** Tables whose rows keep the context. A session keeps the one of its first event. */
export const CONTEXT_TABLES = ["events", "sessions", "errors", "perf"] as const;

/** No square brackets, which redaction leaves in markers such as "[email]", and no control characters. */
// eslint-disable-next-line no-control-regex -- control characters are what it rejects
export const IDENTIFIER = /^[^[\]\x00-\x1f\x7f]+$/;

/**
 * A value that identifies something, or null when it is unknown. Blank says nothing, and a redaction marker would join
 * unrelated releases under one name.
 */
const known = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed && IDENTIFIER.test(trimmed) ? trimmed : null;
};

/** Values for {@link CONTEXT_SQL}, in the same order. */
export const contextValues = (ctx: Context | undefined): (string | null)[] =>
  Object.values(FIELDS).map((field) => known(ctx?.[field]));
