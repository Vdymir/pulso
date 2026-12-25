import { Effect } from "effect";
import { experiment } from "../experiment.ts";
import { type ExperimentInput, experimentSchema, MAX_EXPERIMENTS, type SavedExperiment } from "../experiments.ts";
import { rangeOf } from "../metrics.ts";
import type { Services } from "../services.ts";
import { days, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/**
 * Ad-hoc results of a flag, and saved experiments whose results, SRM check and verdict are computed on read.
 * Saved ones live under experiments/saved so the ad-hoc GET /api/apps/:appId/experiments keeps its contract.
 */
export const experimentRoutes = ({ add, requireApp, scoped, report }: Router, { db, experiments }: Services) => {
  report("experiments", (c, a) => {
    const name = c.query("key"),
      goal = c.query("goal");
    if (!name || !goal) return json({ error: "Specify a flag and a conversion event" }, 400);
    // Optional run boundaries: epoch milliseconds or ISO 8601 dates.
    const instant = (value: string | undefined) => {
      if (!value) return undefined;
      const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
      return Number.isFinite(ms) ? ms : null;
    };
    const start = instant(c.query("start")),
      end = instant(c.query("end")),
      windowHours = c.query("windowHours") ? Number(c.query("windowHours")) : undefined;
    if (start === null || end === null || (start !== undefined && end !== undefined && start >= end))
      return json({ error: "The run start must be a date before the run end" }, 400);
    if (windowHours !== undefined && !(windowHours > 0 && windowHours <= 24 * 365))
      return json({ error: "The conversion window must be more than 0 and at most 8760 hours" }, 400);
    return json(
      experiment(db, a.id, name, goal, rangeOf(days(c)), {
        start,
        end,
        windowMs: windowHours === undefined ? undefined : windowHours * 3_600_000,
        control: c.query("control") || undefined,
      }),
    );
  });

  const invalidExperiment = (detail: string | undefined) => json({ error: "Invalid experiment", detail }, 400);
  const experimentAudit = (e: SavedExperiment, previous?: SavedExperiment) => ({
    name: e.name,
    key: e.key,
    goal: e.goal,
    status: e.status,
    variants: e.variants.length,
    ...(previous && previous.status !== e.status ? { previousStatus: previous.status } : {}),
  });
  /** Validates a body and fills in the variants from the flag, or returns the 400 response. */
  const experimentInput = (appId: string, body: unknown) => {
    const parsed = experimentSchema.safeParse(body);
    if (!parsed.success) return invalidExperiment(issueOf(parsed.error));
    const resolved = experiments.resolve(appId, parsed.data);
    return "problem" in resolved ? invalidExperiment(resolved.problem) : { input: parsed.data as ExperimentInput, ...resolved };
  };

  scoped("experiments/saved", (_c, a) => json({ experiments: experiments.list(a.id) }));
  scoped("experiments/saved/:experimentId", (c, a) => {
    const e = experiments.get(a.id, c.param("experimentId"));
    return e ? json(e) : json({ error: "not found" }, 404);
  });
  report("experiments/saved/:experimentId/results", (c, a) => {
    const e = experiments.get(a.id, c.param("experimentId"));
    if (!e) return json({ error: "not found" }, 404);
    const range = Math.min(Math.max(Math.trunc(days(c)) || 30, 1), 365);
    return json(experiments.results(a.id, e, range));
  });

  add(
    "POST",
    "/api/apps/:appId/experiments/saved",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = experimentInput(a.id, yield* c.body);
        if (!("input" in body)) return body;
        if (experiments.nameTaken(a.id, body.input.name))
          return json({ error: "An experiment with that name already exists" }, 409);
        if (experiments.full(a.id)) return json({ error: `An app can have at most ${MAX_EXPERIMENTS} experiments` }, 409);
        const e = experiments.create(a.id, body.input.name, body.input.status, body.definition, c.principal?.id ?? null);
        c.audit.target = e.id;
        c.audit.details = experimentAudit(e);
        return json(e, 201);
      }),
    { guard: "write", audit: "experiment.create", limit: 20_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/experiments/saved/:experimentId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const previous = a ? experiments.get(a.id, c.param("experimentId")) : null;
        if (!a || !previous) return json({ error: "not found" }, 404);
        const body = experimentInput(a.id, yield* c.body);
        if (!("input" in body)) return body;
        if (experiments.nameTaken(a.id, body.input.name, previous.id))
          return json({ error: "An experiment with that name already exists" }, 409);
        const e = experiments.update(a.id, previous, body.input.name, body.input.status, body.definition);
        c.audit.target = e.id;
        c.audit.details = experimentAudit(e, previous);
        return json(e);
      }),
    { guard: "write", audit: "experiment.update", limit: 20_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/experiments/saved/:experimentId",
    (c) => {
      const e = experiments.get(c.param("appId"), c.param("experimentId"));
      if (!e || !experiments.remove(c.param("appId"), e.id)) return json({ error: "not found" }, 404);
      c.audit.target = e.id;
      c.audit.details = { name: e.name, key: e.key };
      return noContent();
    },
    { guard: "write", audit: "experiment.delete" },
  );
};
