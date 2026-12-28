import { Effect } from "effect";
import type { z } from "zod";
import { deploymentQuery, deploymentSchema, releaseQuery, releaseSchema } from "../registry-schemas.ts";
import { RegistryProblem } from "../registry.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

const refuse = ({ error, conflicts }: RegistryProblem) => json({ error, ...(conflicts ? { conflicts } : {}) }, 409);
const notFound = () => json({ error: "not found" }, 404);

/** The release registry: CI writes what it built and deployed, and people and tools read it back. */
export const registryRoutes = ({ add, requireApp, scoped }: Router, { registry }: Services) => {
  /** `finishes`: what was stored must reach the audit log, also when CI hangs up. */
  const registering = { guard: "releases", limit: 100_000, finishes: true } as const;
  /** CI can check what it registered without access to the app's reports. */
  const reading = { guard: ["read", "releases"] } as const;

  add(
    "POST",
    "/api/apps/:appId/releases",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const body = releaseSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = registry.registerRelease(a.id, body.data);
        if (result instanceof RegistryProblem) return refuse(result);
        const { release, created, added } = result;
        const changed = created || added.length > 0;
        c.audit.skip = !changed;
        c.audit.target = release.releaseId;
        c.audit.details = { commitSha: release.commitSha, repository: release.repository, artifacts: added };
        return json(release, changed ? 201 : 200);
      }),
    { ...registering, audit: "release.register" },
  );

  add(
    "POST",
    "/api/apps/:appId/deployments",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const body = deploymentSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = registry.registerDeployment(a.id, body.data);
        if (result instanceof RegistryProblem) return refuse(result);
        const { deployment, created, added } = result;
        const changed = created || added.length > 0;
        c.audit.skip = !changed;
        c.audit.target = deployment.deploymentId;
        c.audit.details = { releaseId: deployment.releaseId, environment: deployment.environment, platforms: added };
        return json(deployment, changed ? 201 : 200);
      }),
    { ...registering, audit: "deployment.register" },
  );

  /**
   * The filters of a list. An unknown or empty one is an error: ignoring it would answer with releases that the caller
   * did not ask for, for example when a variable of a CI job is not set.
   */
  const filtersOf = <T extends z.ZodType>(schema: T, c: Ctx) => schema.safeParse(c.queries);

  scoped(
    "releases",
    (c, a) => {
      const query = filtersOf(releaseQuery, c);
      return query.success ? json(registry.listReleases(a.id, query.data)) : json({ error: issueOf(query.error) }, 400);
    },
    reading,
  );
  scoped(
    "deployments",
    (c, a) => {
      const query = filtersOf(deploymentQuery, c);
      return query.success ? json(registry.listDeployments(a.id, query.data)) : json({ error: issueOf(query.error) }, 400);
    },
    reading,
  );
  scoped(
    "releases/:id",
    (c, a) => {
      const release = registry.release(a.id, c.param("id"));
      return release ? json(release) : notFound();
    },
    reading,
  );
  scoped(
    "deployments/:id",
    (c, a) => {
      const deployment = registry.deployment(a.id, c.param("id"));
      return deployment ? json(deployment) : notFound();
    },
    reading,
  );

  add(
    "DELETE",
    "/api/apps/:appId/releases/:id",
    (c) => {
      const removed = registry.removeRelease(c.param("appId"), c.param("id"));
      if (removed instanceof RegistryProblem) return refuse(removed);
      if (!removed) return notFound();
      c.audit.details = {
        commitSha: removed.commitSha,
        repository: removed.repository,
        artifacts: removed.artifacts.map((artifact) => artifact.artifactId),
      };
      return noContent();
    },
    { guard: "manage", audit: "release.delete" },
  );
  add(
    "DELETE",
    "/api/apps/:appId/deployments/:id",
    (c) => {
      const removed = registry.removeDeployment(c.param("appId"), c.param("id"));
      if (removed instanceof RegistryProblem) return refuse(removed);
      if (!removed) return notFound();
      c.audit.details = {
        releaseId: removed.releaseId,
        environment: removed.environment,
        platforms: removed.targets.map((target) => target.platform),
      };
      return noContent();
    },
    { guard: "manage", audit: "deployment.delete" },
  );
};
