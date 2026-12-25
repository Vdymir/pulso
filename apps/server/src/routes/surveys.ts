import { Effect } from "effect";
import type { z } from "zod";
import type { Services } from "../services.ts";
import { MAX_SURVEYS, parseCursor, type Survey, surveySchema } from "../surveys.ts";
import { type Ctx, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** Surveys (admin). Reading them and their results needs read access to the app; changing them needs write. */
export const surveyRoutes = ({ add, requireApp, scoped, report }: Router, { surveys }: Services) => {
  const invalidSurvey = (error: z.ZodError) => json({ error: "Invalid survey", detail: issueOf(error) }, 400);
  /** Never the prompts or answers: only what identifies the survey and what changed. */
  const surveyAudit = (s: Survey, previous?: Survey) => ({
    name: s.name,
    status: s.status,
    questions: s.questions.length,
    ...(previous && previous.status !== s.status ? { previousStatus: previous.status } : {}),
  });
  const surveyOf = (c: Ctx) => surveys.get(c.param("appId"), c.param("surveyId"));

  scoped("surveys", (_c, a) => json({ surveys: surveys.list(a.id) }));
  scoped("surveys/:surveyId", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    return s ? json(s) : json({ error: "not found" }, 404);
  });
  report("surveys/:surveyId/results", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    return s ? json(surveys.results(s)) : json({ error: "not found" }, 404);
  });
  // Older text answers, one page at a time: pass `nextCursor` back as `cursor`.
  report("surveys/:surveyId/answers/:questionId", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    const question = s?.questions.find((x) => x.id === c.param("questionId"));
    if (!s || question?.type !== "text") return json({ error: "not found" }, 404);
    const cursor = parseCursor(c.query("cursor"));
    const limit = c.query("limit") ? Number(c.query("limit")) : undefined;
    if (cursor === null || (limit !== undefined && !Number.isFinite(limit))) return json({ error: "Invalid page" }, 400);
    return json(
      surveys.textAnswers(s, question.id, { ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { limit } : {}) }),
    );
  });

  add(
    "POST",
    "/api/apps/:appId/surveys",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = surveySchema.safeParse(yield* c.body);
        if (!body.success) return invalidSurvey(body.error);
        if (surveys.full(a.id)) return json({ error: `An app can have at most ${MAX_SURVEYS} surveys` }, 409);
        const s = surveys.create(a.id, body.data, c.principal?.id ?? null);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s);
        return json(s, 201);
      }),
    { guard: "write", audit: "survey.create", limit: 50_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/surveys/:surveyId",
    (c) =>
      Effect.gen(function* () {
        const previous = surveyOf(c);
        if (!previous) return json({ error: "not found" }, 404);
        const body = surveySchema.safeParse(yield* c.body);
        if (!body.success) return invalidSurvey(body.error);
        const s = surveys.update(c.param("appId"), previous, body.data);
        if ("error" in s) return json({ error: "Questions can only change while the survey is a draft" }, 409);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s);
        return json(s);
      }),
    { guard: "write", audit: "survey.update", limit: 50_000 },
  );

  for (const [action, to] of [
    ["start", "active"],
    ["stop", "stopped"],
  ] as const)
    add(
      "POST",
      `/api/apps/:appId/surveys/:surveyId/${action}`,
      (c) => {
        const previous = surveyOf(c);
        if (!previous) return json({ error: "not found" }, 404);
        const s = surveys.transition(c.param("appId"), previous, to);
        if ("error" in s)
          return json({ error: to === "active" ? "The survey is already active" : "Only an active survey can be stopped" }, 409);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s, previous);
        return json(s);
      },
      { guard: "write", audit: `survey.${action}` },
    );

  add(
    "DELETE",
    "/api/apps/:appId/surveys/:surveyId",
    (c) => {
      const s = surveyOf(c);
      if (!s || !surveys.remove(c.param("appId"), s.id)) return json({ error: "not found" }, 404);
      c.audit.target = s.id;
      c.audit.details = { name: s.name, status: s.status };
      return noContent();
    },
    { guard: "write", audit: "survey.delete" },
  );
};
