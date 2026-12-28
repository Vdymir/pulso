// Validators of the fix attempts of an issue (protocol/issue-fix.md). protocol/generate.mjs derives the JSON Schemas.
import { z } from "zod";
import { commitSchema, identifier, repositorySchema } from "./registry-schemas.ts";

/** Attempts per issue, and releases or deployments per list. */
export const FIX_LIMIT = 20;

/** It is a segment of the route, so nothing that a URL would resolve or encode. */
export const fixIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "Use 1 to 80 letters, digits, dots, _ or -, starting with a letter or digit");

const hash = z.string().regex(/^[0-9a-f]{64}$/, "Expected a SHA-256 in lowercase hex (64 characters)");

const urlOf = (value: string) => (URL.canParse(value) ? new URL(value) : null);
/** Pulso never opens these URLs, but people do: only the exact address that a browser would show. */
const linkSchema = z
  .string()
  .max(300)
  .regex(/^https:\/\/[^\s@?#\\]+$/, "Expected an https URL without user, query or fragment")
  .refine((value) => urlOf(value)?.href === value, "Expected a complete https URL, as a browser writes it");
const repository = repositorySchema.refine((value) => urlOf(value) !== null, "Expected a valid URL");

const reproductionSchema = z
  .strictObject({
    outcome: z.enum(["reproduced", "not-reproduced", "blocked"]),
    confirmed: z.boolean(),
    commitSha: commitSchema,
    platform: identifier,
    diagnosticSha256: hash,
    /** The hash of the record of `pulso reproduce`, to find the file. */
    recordSha256: hash,
  })
  .refine((r) => !r.confirmed || r.outcome === "reproduced", "Only a reproduced issue can be confirmed");

const regressionSchema = z.strictObject({
  proven: z.boolean(),
  affectedCommit: commitSchema,
  fixedCommit: commitSchema,
  platform: identifier,
  testSha256: hash,
  /** The hash of the record of `pulso regression`, to find the file. */
  recordSha256: hash,
});

const ciSchema = z.strictObject({
  status: z.enum(["passed", "failed"]),
  commitSha: commitSchema,
  url: linkSchema.optional(),
});

const ids = z.array(identifier).max(FIX_LIMIT);

/** Everything that a client can say about an attempt. Pulso checks none of it when it arrives. */
export const factShape = {
  affectedCommit: commitSchema,
  repository,
  reproduction: reproductionSchema,
  regression: regressionSchema,
  pullRequestUrl: linkSchema,
  fixCommit: commitSchema,
  ci: ciSchema,
  /** Releases and deployments that somebody says contain the fix, for the ones built from another commit. */
  declaredReleases: ids,
  declaredDeployments: ids,
};
export type FactName = keyof typeof factShape;
export const FACTS = Object.keys(factShape) as FactName[];

/** Strict: a misspelled field must fail instead of being lost. */
export const issueFixSchema = z
  .strictObject({
    /** The revision that the caller read. With it, each fact of the request takes the place of the stored one. */
    revision: z.number().int().min(1).optional(),
    ...z.strictObject(factShape).partial().shape,
  })
  .refine((body) => FACTS.some((name) => body[name] !== undefined), "Send at least one fact");
export type IssueFixInput = z.infer<typeof issueFixSchema>;

const reported = <T extends z.ZodType>(value: T) => z.object({ value, reportedAt: z.number() }).nullable();
const commitState = z.enum(["registered", "unregistered", "unknown"]);
const match = z.enum(["same_commit", "other_commit", "unknown"]);
/** `commit`: the registry has it at exactly the fix commit. `declared`: only somebody's word. */
const contained = { basis: z.enum(["commit", "declared"]), registered: z.boolean(), commitSha: z.string().nullable() };

export const issueFixAttemptSchema = z.object({
  fixId: fixIdSchema,
  revision: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** What clients said. Never verified, whatever it says. */
  reported: z.object({
    affectedCommit: reported(commitSchema),
    repository: reported(repository),
    reproduction: reported(reproductionSchema),
    regression: reported(regressionSchema),
    pullRequestUrl: reported(linkSchema),
    fixCommit: reported(commitSchema),
    ci: reported(ciSchema),
    declaredReleases: reported(ids),
    declaredDeployments: reported(ids),
  }),
  /** What Pulso compared, with the release registry and between the reported commits. */
  checked: z.object({
    affectedCommit: commitState,
    fixCommit: commitState,
    reproduction: match,
    regression: match,
    ci: match,
  }),
  /** Where the fix is known or said to be. Something that is not here is unknown, not "without the fix". */
  contains: z.object({
    releases: z.array(z.object({ releaseId: z.string(), ...contained, registeredAt: z.number().nullable() })),
    deployments: z.array(
      z.object({
        deploymentId: z.string(),
        ...contained,
        releaseId: z.string().nullable(),
        environment: z.string().nullable(),
        platforms: z.array(z.string()),
        registeredAt: z.number().nullable(),
      }),
    ),
    /** Whether there are more registered ones than the newest that are listed. */
    more: z.boolean(),
  }),
});
export type IssueFixAttempt = z.infer<typeof issueFixAttemptSchema>;

export const issueFixesSchema = z.object({ issueId: z.string(), fixes: z.array(issueFixAttemptSchema).max(FIX_LIMIT) });
