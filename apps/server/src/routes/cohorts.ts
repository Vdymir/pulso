import { Effect } from "effect";
import { z } from "zod";
import { cohortSchema, definitionSchema, MAX_COHORTS, validCursor } from "../cohorts.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** Saved cohorts. Definitions are per app; members are computed on read, one bounded page at a time. */
export const cohortRoutes = ({ add, requireApp, scoped, report }: Router, { cohorts }: Services) => {
  const invalidCohort = (error: z.ZodError) => json({ error: "Invalid cohort", detail: issueOf(error) }, 400);
  const cohortAudit = (input: {
    name: string;
    definition: { match: string; activeDays: number; conditions: { type: string }[] };
  }) => ({
    // Condition types only: trait values may hold personal data.
    name: input.name,
    match: input.definition.match,
    activeDays: input.definition.activeDays,
    conditions: input.definition.conditions.map((x) => x.type),
  });
  const pageOptions = (c: Ctx) => {
    const cursor = c.query("cursor") || undefined;
    const limit = c.query("limit") ? Number(c.query("limit")) : undefined;
    if (!validCursor(cursor) || (limit !== undefined && !Number.isFinite(limit))) return null;
    return { ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { limit } : {}) };
  };

  scoped("cohorts", (_c, a) => json(cohorts.list(a.id)));
  scoped("cohorts/:cohortId", (c, a) => {
    const cohort = cohorts.get(a.id, c.param("cohortId"));
    return cohort ? json(cohort) : json({ error: "not found" }, 404);
  });
  report("cohorts/:cohortId/members", (c, a) => {
    const cohort = cohorts.get(a.id, c.param("cohortId"));
    if (!cohort) return json({ error: "not found" }, 404);
    const page = pageOptions(c);
    if (!page) return json({ error: "Invalid page" }, 400);
    return json(cohorts.members(a.id, cohort.definition, page));
  });

  // Previewing a definition only reads data, even though it travels in a POST body.
  add(
    "POST",
    "/api/apps/:appId/cohorts/preview",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = z
          .object({ definition: definitionSchema, limit: z.number().int().min(1).max(100).default(20) })
          .safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        return json(cohorts.members(a.id, body.data.definition, { limit: body.data.limit }));
      }),
    { guard: "read", limit: 20_000, heavy: true },
  );

  add(
    "POST",
    "/api/apps/:appId/cohorts",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = cohortSchema.safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        if (cohorts.nameTaken(a.id, body.data.name)) return json({ error: "A cohort with that name already exists" }, 409);
        if (cohorts.full(a.id)) return json({ error: `An app can have at most ${MAX_COHORTS} cohorts` }, 409);
        const cohort = cohorts.create(a.id, body.data, c.principal?.id ?? null);
        c.audit.target = cohort.id;
        c.audit.details = cohortAudit(cohort);
        return json(cohort, 201);
      }),
    { guard: "write", audit: "cohort.create", limit: 20_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/cohorts/:cohortId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const id = c.param("cohortId");
        if (!a || !cohorts.get(a.id, id)) return json({ error: "not found" }, 404);
        const body = cohortSchema.safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        if (cohorts.nameTaken(a.id, body.data.name, id)) return json({ error: "A cohort with that name already exists" }, 409);
        const cohort = cohorts.update(a.id, id, body.data);
        if (!cohort) return json({ error: "not found" }, 404);
        c.audit.target = cohort.id;
        c.audit.details = cohortAudit(cohort);
        return json(cohort);
      }),
    { guard: "write", audit: "cohort.update", limit: 20_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/cohorts/:cohortId",
    (c) => {
      const cohort = cohorts.get(c.param("appId"), c.param("cohortId"));
      if (!cohort || !cohorts.remove(c.param("appId"), cohort.id)) return json({ error: "not found" }, 404);
      c.audit.target = cohort.id;
      c.audit.details = { name: cohort.name };
      return noContent();
    },
    { guard: "write", audit: "cohort.delete" },
  );
};
