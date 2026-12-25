// Survey definitions, targeting and responses: their limits and validation.

import { z } from "zod";

export const MAX_QUESTIONS = 10;
export const MAX_CHOICES = 10;
export const MAX_TEXT_ANSWER = 2000;
export const SURVEY_STATUSES = ["draft", "active", "stopped"] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];
export const OUTCOMES = ["shown", "dismissed", "completed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// ───────── Definitions (admin API) ─────────

const QUESTION_ID = /^[a-z0-9_-]{1,40}$/;
export const questionId = z.string().regex(QUESTION_ID, "use 1-40 lowercase letters, digits, _ or -");
const prompt = z.string().trim().min(1).max(300);
const required = z.boolean().default(false);
const scaleLabel = z.string().trim().min(1).max(60).optional();
const choices = z
  .array(z.string().trim().min(1).max(100))
  .min(2)
  .max(MAX_CHOICES)
  .refine((list) => new Set(list).size === list.length, "choices must be unique");

const scale = { id: questionId, prompt, required, lowLabel: scaleLabel, highLabel: scaleLabel };
const choice = { id: questionId, prompt, required, choices };

/** Strict objects, so a field that does not apply to the type (choices on a rating) is an error, not ignored. */
export const questionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("rating"), ...scale }),
  z.strictObject({ type: z.literal("nps"), ...scale }),
  z.strictObject({ type: z.literal("single"), ...choice }),
  z.strictObject({ type: z.literal("multiple"), ...choice }),
  z.strictObject({ type: z.literal("text"), id: questionId, prompt, required }),
]);
export type Question = z.infer<typeof questionSchema>;

/** Digits separated by dots, with an optional pre-release or build suffix: 2, 2.1, 2.1.0, 2.1.0-beta.1. */
const VERSION = /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/;

export const DEFAULT_TARGETING = { event: null, platforms: null, minAppVersion: null, sample: 100 } as const;

export const targetingSchema = z.strictObject({
  /** Event that triggers the survey on the client, or null to make it available any time. */
  event: z.string().trim().min(1).max(120).nullable().default(null),
  /** Platforms that receive the survey, compared without case, or null for all. */
  platforms: z
    .array(z.string().trim().toLowerCase().min(1).max(80))
    .min(1)
    .max(20)
    .transform((list) => [...new Set(list)])
    .nullable()
    .default(null),
  /** Lowest app version that receives the survey, or null for all. */
  minAppVersion: z.string().trim().max(40).regex(VERSION, "use a version such as 2.1.0").nullable().default(null),
  /** Percentage of users (1-100) who receive it. Each user's bucket is stable per survey. */
  sample: z.number().int().min(1).max(100).default(100),
});
export type Targeting = z.infer<typeof targetingSchema>;

export const surveySchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    questions: z.array(questionSchema).min(1).max(MAX_QUESTIONS),
    targeting: targetingSchema.default({ ...DEFAULT_TARGETING }),
  })
  .superRefine((s, ctx) => {
    const ids = s.questions.map((q) => q.id);
    const repeated = ids.findIndex((id, i) => ids.indexOf(id) !== i);
    if (repeated >= 0)
      ctx.addIssue({ code: "custom", path: ["questions", repeated, "id"], message: "question IDs must be unique" });
  });
export type SurveyInput = z.infer<typeof surveySchema>;

// ───────── Client requests (protocol, /v1) ─────────

const clientId = z.string().min(1).max(100);
const identity = { userId: z.string().max(200).optional(), anonymousId: clientId.optional() };
const platform = z.string().min(1).max(80);
const appVersion = z.string().max(80).optional();

/** `POST /v1/surveys`: who is asking, to pick the surveys they may see. */
export const surveysRequestSchema = z.object({ platform, appVersion, ...identity });
export type SurveysRequest = z.infer<typeof surveysRequestSchema>;

const answerValue = z.union([z.number(), z.string().max(MAX_TEXT_ANSWER), z.array(z.string().max(100)).min(1).max(MAX_CHOICES)]);

const outcomeBase = {
  /** Client-generated UUID. Retries reuse it, and the server stores each ID once. */
  id: clientId,
  surveyId: z.string().min(1).max(100),
  ts: z.number().int().positive(),
  sessionId: clientId.optional(),
  platform,
  appVersion,
  ...identity,
};

/** `POST /v1/surveys/responses`: one outcome. Only `completed` carries answers, keyed by question ID. */
export const surveyResponseSchema = z.discriminatedUnion("kind", [
  z.object({ ...outcomeBase, kind: z.literal("shown"), answers: z.never().optional() }),
  z.object({ ...outcomeBase, kind: z.literal("dismissed"), answers: z.never().optional() }),
  z.object({ ...outcomeBase, kind: z.literal("completed"), answers: z.record(questionId, answerValue) }),
]);
export type SurveyResponse = z.infer<typeof surveyResponseSchema>;
export type AnswerValue = z.infer<typeof answerValue>;

/**
 * Checks `completed` answers against the stored questions. Returns the answers to store (text trimmed) or the
 * first problem, as "q1: …".
 */
export const checkAnswers = (
  questions: readonly Question[],
  answers: Record<string, AnswerValue>,
): { answers: Record<string, AnswerValue> } | { problem: string } => {
  const byId = new Map(questions.map((q) => [q.id, q]));
  for (const id of Object.keys(answers)) if (!byId.has(id)) return { problem: `${id}: unknown question` };
  const out: Record<string, AnswerValue> = {};
  for (const q of questions) {
    const value = answers[q.id];
    if (value === undefined) {
      if (q.required) return { problem: `${q.id}: this question is required` };
      continue;
    }
    const fail = (text: string) => ({ problem: `${q.id}: ${text}` });
    switch (q.type) {
      case "rating":
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5)
          return fail("use a whole number from 1 to 5");
        break;
      case "nps":
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10)
          return fail("use a whole number from 0 to 10");
        break;
      case "single":
        if (typeof value !== "string" || !q.choices.includes(value)) return fail("use one of the choices");
        break;
      case "multiple":
        if (!Array.isArray(value) || value.length === 0 || !value.every((v) => q.choices.includes(v)))
          return fail("use a list of the choices");
        if (new Set(value).size !== value.length) return fail("each choice can be picked once");
        break;
      case "text": {
        if (typeof value !== "string") return fail("use text");
        const text = value.trim();
        if (text.length === 0 || text.length > MAX_TEXT_ANSWER)
          return fail(`use 1 to ${MAX_TEXT_ANSWER} characters after trimming`);
        out[q.id] = text;
        continue;
      }
    }
    out[q.id] = value;
  }
  return { answers: out };
};
