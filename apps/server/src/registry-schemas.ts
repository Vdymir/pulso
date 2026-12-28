// Validators of the release registry (protocol/release-registry.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { IDENTIFIER } from "./execution-context.ts";
import { runtimeVersionSchema, updateIdSchema } from "./ota-schemas.ts";

/** The same values that events may carry in `ctx`, so a registered one can always be matched. */
export const identifier = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(IDENTIFIER, "Square brackets and control characters are not allowed");

export const commitSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Expected a full commit SHA in lowercase hex (40 or 64 characters)");
const artifactIdSchema = z.string().regex(/^[0-9a-f]{64}$/, "Expected a SHA-256 in lowercase hex (64 characters)");
/** Without user, query or fragment, so it can never hold a credential. */
export const repositorySchema = z
  .string()
  .max(300)
  .regex(/^https:\/\/[^\s@?#]+$/, "Expected an https URL without user, query or fragment");

/** What the file itself says it is. */
const build = {
  appVersion: identifier.optional(),
  buildNumber: identifier.optional(),
  runtimeVersion: runtimeVersionSchema.optional(),
};

const unique =
  <T>(field: keyof T & string) =>
  (list: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<unknown>();
    for (const [i, item] of list.entries()) {
      if (seen.has(item[field])) ctx.addIssue({ code: "custom", path: [i, field], message: "It is repeated" });
      seen.add(item[field]);
    }
  };

const artifactSchema = z.strictObject({
  artifactId: artifactIdSchema,
  /** Left out when the file serves several platforms, such as one Expo export. */
  platform: identifier.optional(),
  ...build,
});
export type ArtifactInput = z.infer<typeof artifactSchema>;

/** Strict objects: a misspelled field must fail in CI instead of being registered as unknown for good. */
export const releaseSchema = z.strictObject({
  releaseId: identifier,
  commitSha: commitSchema,
  repository: repositorySchema.optional(),
  artifacts: z.array(artifactSchema).max(50).superRefine(unique("artifactId")).optional(),
});
export type ReleaseInput = z.infer<typeof releaseSchema>;

const targetSchema = z.strictObject({
  platform: identifier,
  artifactId: artifactIdSchema.optional(),
  ...build,
  channel: identifier.optional(),
  updateId: updateIdSchema.optional(),
});
export type TargetInput = z.infer<typeof targetSchema>;

export const deploymentSchema = z.strictObject({
  deploymentId: identifier,
  releaseId: identifier,
  environment: identifier,
  targets: z.array(targetSchema).min(1).max(20).superRefine(unique("platform")),
});
export type DeploymentInput = z.infer<typeof deploymentSchema>;

const page = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().min(1).optional(),
};
export const releaseQuery = z.strictObject({
  commitSha: commitSchema.optional(),
  artifactId: artifactIdSchema.optional(),
  ...page,
});
export type ReleaseQuery = z.infer<typeof releaseQuery>;

export const deploymentQuery = z.strictObject({
  releaseId: identifier.optional(),
  environment: identifier.optional(),
  ...targetSchema.partial().shape,
  ...page,
});
export type DeploymentQuery = z.infer<typeof deploymentQuery>;
