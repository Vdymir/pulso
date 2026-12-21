// Headless surveys: the server stores definitions, decides which surveys a client may show and records the
// outcomes. The app draws the UI with the questions it receives (see docs/surveys.md and protocol/README.md).
//
// Delivery (`POST /v1/surveys`) runs on every app start, so it stays cheap and never depends on planner
// statistics (the server never runs ANALYZE):
//   1. the app's active surveys, from surveys_app_status;
//   2. the identity's linked user, a primary key lookup on identities;
//   3. the surveys this identity completed or dismissed, from survey_responses_user.
// Platform, version and sampling are then checked in memory over at most MAX_SURVEYS rows.
import { z } from "zod";
import { type DB, parse } from "./db.ts";
import { bucket, compareVersions, DAY, nowMillis, shortId } from "./util.ts";

export const MAX_SURVEYS = 100;
export const MAX_QUESTIONS = 10;
export const MAX_CHOICES = 10;
export const MAX_TEXT_ANSWER = 2000;
/** Text answers per page in results. */
export const TEXT_PAGE = 20;
export const MAX_TEXT_PAGE = 100;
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

// ───────── Storage ─────────

export interface Survey {
  id: string;
  name: string;
  status: SurveyStatus;
  questions: Question[];
  targeting: Targeting;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  /** When it first became active, kept when a stopped survey is started again, and when it was last stopped. */
  startedAt: number | null;
  stoppedAt: number | null;
}

/** What clients receive: enough to draw the survey and to know when to show it. */
export interface PublicSurvey {
  id: string;
  name: string;
  questions: Question[];
  trigger: string | null;
}

type SurveyRow = {
  id: string;
  name: string;
  status: SurveyStatus;
  questions: string;
  targeting: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  stopped_at: number | null;
};

const toSurvey = (r: SurveyRow): Survey => ({
  id: r.id,
  name: r.name,
  status: r.status,
  questions: parse<Question[]>(r.questions) ?? [],
  targeting: { ...DEFAULT_TARGETING, ...parse<Partial<Targeting>>(r.targeting) },
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  startedAt: r.started_at,
  stoppedAt: r.stopped_at,
});

export type Counts = Record<Outcome, number>;

export type QuestionResult = { id: string; type: Question["type"]; prompt: string; answered: number } & (
  | { type: "rating"; distribution: { value: number; count: number }[]; average: number | null }
  | {
      type: "nps";
      distribution: { value: number; count: number }[];
      promoters: number;
      passives: number;
      detractors: number;
      /** % promoters minus % detractors, rounded to a whole number from -100 to 100. */
      score: number | null;
    }
  | { type: "single" | "multiple"; choices: { choice: string; count: number }[] }
  | { type: "text"; answers: TextPage }
);

export interface TextPage {
  items: { id: string; text: string; ts: number; platform: string | null; appVersion: string | null }[];
  /** Pass back as `cursor` for the next, older page. Null on the last page. */
  nextCursor: string | null;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** JSON path of one answer. Question IDs only hold [a-z0-9_-], so quoting them is enough. */
const answerPath = (id: string) => `$."${id}"`;

/** Cursors are `<ts>.<response id>` of the last answer on the page. */
export const parseCursor = (cursor: string | undefined): { ts: number; id: string } | null | undefined => {
  if (cursor === undefined || cursor === "") return undefined;
  const m = /^(\d{1,16})\.(.{1,100})$/.exec(cursor);
  return m ? { ts: Number(m[1]), id: m[2] as string } : null;
};

/** Queries that run on hot paths, exported so tests can check that each one uses its index. */
export const SQL = {
  active: "SELECT id, name, questions, targeting FROM surveys WHERE app_id = ? AND status = 'active' ORDER BY started_at, id",
  /** Surveys an identity completed or dismissed, for `keys` user keys (1 to 3). */
  answered: (keys: number) =>
    `SELECT DISTINCT survey_id FROM survey_responses
     WHERE app_id = ? AND user_key IN (${Array.from({ length: keys }, () => "?").join(", ")}) AND kind IN ('completed', 'dismissed')`,
  counts: "SELECT kind, COUNT(*) n FROM survey_responses WHERE survey_id = ? GROUP BY kind",
  answers: "SELECT answers FROM survey_responses WHERE survey_id = ? AND kind = 'completed'",
  text: `SELECT id, ts, platform, app_version, json_extract(answers, ?) AS text FROM survey_responses
    WHERE survey_id = ? AND kind = 'completed' AND (ts, id) < (?, ?) AND json_extract(answers, ?) IS NOT NULL
    ORDER BY ts DESC, id DESC LIMIT ?`,
};

export const createSurveys = (db: DB, options: { now?: () => number; id?: () => string } = {}) => {
  const now = options.now ?? nowMillis;
  const newId = options.id ?? shortId;
  const q = {
    list: db.prepare("SELECT * FROM surveys WHERE app_id = ? ORDER BY created_at DESC, id"),
    get: db.prepare("SELECT * FROM surveys WHERE app_id = ? AND id = ?"),
    count: db.prepare("SELECT COUNT(*) n FROM surveys WHERE app_id = ?"),
    active: db.prepare(SQL.active),
    insert: db.prepare(
      `INSERT INTO surveys (id, app_id, name, status, questions, targeting, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    ),
    update: db.prepare("UPDATE surveys SET name = ?, questions = ?, targeting = ?, updated_at = ? WHERE app_id = ? AND id = ?"),
    status: db.prepare(
      "UPDATE surveys SET status = ?, started_at = ?, stopped_at = ?, updated_at = ? WHERE app_id = ? AND id = ?",
    ),
    delete: db.prepare("DELETE FROM surveys WHERE app_id = ? AND id = ?"),
    linkedUser: db.prepare("SELECT user_id FROM identities WHERE app_id = ? AND anonymous_id = ?"),
    insertResponse: db.prepare(
      `INSERT OR IGNORE INTO survey_responses
         (id, app_id, survey_id, kind, answers, ts, received_at, user_key, user_id, anonymous_id, session_id, platform, app_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    counts: db.prepare(SQL.counts),
    answers: db.prepare(SQL.answers),
    text: db.prepare(SQL.text),
  };
  /** One statement per number of identity keys (1 to 3). */
  const answered = [1, 2, 3].map((n) => db.prepare(SQL.answered(n)));

  const get = (appId: string, id: string) => {
    const row = q.get.get(appId, id) as SurveyRow | undefined;
    return row ? toSurvey(row) : null;
  };
  const countsOf = (surveyId: string): Counts => {
    const counts: Counts = { shown: 0, dismissed: 0, completed: 0 };
    for (const r of q.counts.all(surveyId) as { kind: Outcome; n: number }[]) counts[r.kind] = Number(r.n);
    return counts;
  };
  /** Every survey of the app, newest first, with how many outcomes each has. */
  const list = (appId: string) => (q.list.all(appId) as SurveyRow[]).map((r) => ({ ...toSurvey(r), counts: countsOf(r.id) }));
  const full = (appId: string) => Number((q.count.get(appId) as { n: number }).n) >= MAX_SURVEYS;

  const create = (appId: string, input: SurveyInput, createdBy: string | null) => {
    const id = newId();
    const at = now();
    q.insert.run(id, appId, input.name, JSON.stringify(input.questions), JSON.stringify(input.targeting), createdBy, at, at);
    return get(appId, id) as Survey;
  };

  /** Saves a new name, questions and targeting. Questions only change while the survey is a draft. */
  const update = (appId: string, previous: Survey, input: SurveyInput): Survey | { error: "locked" } => {
    const questions = JSON.stringify(input.questions);
    if (previous.status !== "draft" && questions !== JSON.stringify(previous.questions)) return { error: "locked" };
    q.update.run(input.name, questions, JSON.stringify(input.targeting), now(), appId, previous.id);
    return get(appId, previous.id) as Survey;
  };

  /** Starts (draft or stopped → active) or stops (active → stopped) a survey. */
  const transition = (appId: string, previous: Survey, to: "active" | "stopped"): Survey | { error: "conflict" } => {
    if (to === "active" && previous.status === "active") return { error: "conflict" };
    if (to === "stopped" && previous.status !== "active") return { error: "conflict" };
    const at = now();
    // Starting again continues the same survey, so its first start is kept.
    if (to === "active") q.status.run("active", previous.startedAt ?? at, null, at, appId, previous.id);
    else q.status.run("stopped", previous.startedAt, at, at, appId, previous.id);
    return get(appId, previous.id) as Survey;
  };

  const remove = (appId: string, id: string) => q.delete.run(appId, id).changes > 0;

  /**
   * The user keys an identity's outcomes are stored under: the user ID, the anonymous ID as `anon:<id>`, and the
   * user that anonymous ID is linked to. Same keys as ingest.ts, so erasure and export find the rows.
   */
  const keysOf = (appId: string, who: { userId?: string | undefined; anonymousId?: string | undefined }) => {
    const keys = new Set<string>();
    if (who.userId) keys.add(who.userId);
    if (who.anonymousId) {
      keys.add(`anon:${who.anonymousId}`);
      const linked = q.linkedUser.get(appId, who.anonymousId) as { user_id: string } | undefined;
      if (linked) keys.add(linked.user_id);
    }
    return [...keys];
  };
  const userKeyOf = (appId: string, who: { userId?: string | undefined; anonymousId?: string | undefined }) => {
    if (who.userId) return who.userId;
    if (!who.anonymousId) return null;
    const linked = q.linkedUser.get(appId, who.anonymousId) as { user_id: string } | undefined;
    return linked?.user_id ?? `anon:${who.anonymousId}`;
  };

  /**
   * Whether a user falls in a survey's sample: SHA-256 of `<surveyId>:<userId ?? anonymousId>`, first four bytes as
   * a big-endian unsigned integer, modulo 100, below `sample`. Without an identity only full samples match.
   */
  const sampled = (surveyId: string, sample: number, unit: string | undefined) =>
    sample >= 100 || (!!unit && bucket(`${surveyId}:${unit}`) < sample);

  /** The surveys this client may show now. */
  const eligible = (appId: string, request: SurveysRequest): PublicSurvey[] => {
    const rows = q.active.all(appId) as Pick<SurveyRow, "id" | "name" | "questions" | "targeting">[];
    if (rows.length === 0) return [];
    const platform = request.platform.toLowerCase();
    const unit = request.userId || request.anonymousId || undefined;
    const candidates = rows.filter((r) => {
      const t: Targeting = { ...DEFAULT_TARGETING, ...parse<Partial<Targeting>>(r.targeting) };
      if (t.platforms && !t.platforms.includes(platform)) return false;
      if (t.minAppVersion && (!request.appVersion || compareVersions(request.appVersion, t.minAppVersion) < 0)) return false;
      return sampled(r.id, t.sample, unit);
    });
    if (candidates.length === 0) return [];
    const keys = keysOf(appId, request);
    const done = keys.length
      ? new Set((answered[keys.length - 1]!.all(appId, ...keys) as { survey_id: string }[]).map((r) => r.survey_id))
      : new Set<string>();
    return candidates
      .filter((r) => !done.has(r.id))
      .map((r) => ({
        id: r.id,
        name: r.name,
        questions: parse<Question[]>(r.questions) ?? [],
        trigger: parse<Partial<Targeting>>(r.targeting)?.event ?? null,
      }));
  };

  /**
   * Records one outcome. Drafts and deleted surveys are unknown; stopped ones still accept outcomes that arrive
   * late from offline queues. A repeated response ID is accepted and stored once.
   */
  const record = (appId: string, r: SurveyResponse): { accepted: true } | { error: "not found" } | { problem: string } => {
    const survey = get(appId, r.surveyId);
    if (!survey || survey.status === "draft") return { error: "not found" };
    let answers: Record<string, AnswerValue> | null = null;
    if (r.kind === "completed") {
      const checked = checkAnswers(survey.questions, r.answers);
      if ("problem" in checked) return checked;
      answers = checked.answers;
    }
    const at = now();
    // Clocks on devices can be wrong: keep times within the last 30 days and the next hour, like events.
    const ts = Math.min(Math.max(r.ts, at - 30 * DAY), at + 3_600_000);
    q.insertResponse.run(
      r.id,
      appId,
      survey.id,
      r.kind,
      answers ? JSON.stringify(answers) : null,
      ts,
      at,
      userKeyOf(appId, r),
      r.userId ?? null,
      r.anonymousId ?? null,
      r.sessionId ?? null,
      r.platform,
      r.appVersion ?? null,
    );
    return { accepted: true };
  };

  /** One page of a text question's answers, newest first. */
  const textAnswers = (
    survey: Survey,
    questionId: string,
    page: { cursor?: { ts: number; id: string }; limit?: number } = {},
  ) => {
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? TEXT_PAGE) || TEXT_PAGE, 1), MAX_TEXT_PAGE);
    const after = page.cursor ?? { ts: Number.MAX_SAFE_INTEGER, id: "" };
    const path = answerPath(questionId);
    const rows = q.text.all(path, survey.id, after.ts, after.id, path, limit + 1) as {
      id: string;
      ts: number;
      platform: string | null;
      app_version: string | null;
      text: unknown;
    }[];
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id,
      text: String(r.text),
      ts: r.ts,
      platform: r.platform,
      appVersion: r.app_version,
    }));
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? `${last.ts}.${last.id}` : null } satisfies TextPage;
  };

  /** Outcome counts and per-question results over every completed response. */
  const results = (survey: Survey) => {
    const counts = countsOf(survey.id);
    const values = new Map<string, AnswerValue[]>(survey.questions.map((x) => [x.id, []]));
    for (const row of q.answers.all(survey.id) as { answers: string | null }[]) {
      const answers = parse<Record<string, AnswerValue>>(row.answers) ?? {};
      for (const [id, value] of Object.entries(answers)) values.get(id)?.push(value);
    }
    const questions = survey.questions.map((question): QuestionResult => {
      const given = values.get(question.id) ?? [];
      const base = { id: question.id, prompt: question.prompt, answered: given.length };
      const numbers = given.filter((v): v is number => typeof v === "number");
      const distribution = (from: number, to: number) =>
        range(from, to).map((value) => ({ value, count: numbers.filter((n) => n === value).length }));
      switch (question.type) {
        case "rating": {
          const sum = numbers.reduce((a, b) => a + b, 0);
          return {
            ...base,
            type: "rating",
            distribution: distribution(1, 5),
            average: numbers.length ? round(sum / numbers.length, 2) : null,
          };
        }
        case "nps": {
          const promoters = numbers.filter((n) => n >= 9).length;
          const detractors = numbers.filter((n) => n <= 6).length;
          return {
            ...base,
            type: "nps",
            distribution: distribution(0, 10),
            promoters,
            passives: numbers.length - promoters - detractors,
            detractors,
            score: numbers.length ? Math.round(((promoters - detractors) / numbers.length) * 100) : null,
          };
        }
        case "single":
        case "multiple": {
          const picked = given.flatMap((v) => (Array.isArray(v) ? v : [v]));
          return {
            ...base,
            type: question.type,
            choices: question.choices.map((c) => ({ choice: c, count: picked.filter((p) => p === c).length })),
          };
        }
        case "text":
          return { ...base, type: "text", answers: textAnswers(survey, question.id) };
      }
    });
    return {
      survey,
      ...counts,
      /** Completed ÷ shown, at most 1, or null before the survey is shown. */
      completionRate: counts.shown ? Math.min(1, round(counts.completed / counts.shown, 4)) : null,
      questions,
      computedAt: now(),
    };
  };

  return { list, get, full, create, update, transition, remove, eligible, record, results, textAnswers };
};

export type Surveys = ReturnType<typeof createSurveys>;
