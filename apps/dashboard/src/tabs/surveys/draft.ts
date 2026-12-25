// The editable copy of a survey, its checks and the API input it becomes.
import type { Survey, SurveyInput, SurveyQuestion, SurveyQuestionType, SurveyStatus } from "../../api.ts";
import { tr } from "../../locale.ts";

/** Same limits as apps/server/src/surveys.ts. */
export const MAX_QUESTIONS = 10;
const MAX_CHOICES = 10;
const QUESTION_ID = /^[a-z0-9_-]{1,40}$/;
const VERSION = /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/;

export const TYPE_LABEL: Record<SurveyQuestionType, string> = {
  rating: tr("Rating (1–5)", "Valoración (1–5)"),
  nps: tr("NPS (0–10)", "NPS (0–10)"),
  single: tr("Single choice", "Opción única"),
  multiple: tr("Multiple choice", "Opción múltiple"),
  text: tr("Text", "Texto"),
};

export const STATUS_LABEL: Record<SurveyStatus, string> = {
  draft: tr("Draft", "Borrador"),
  active: tr("Active", "Activa"),
  stopped: tr("Stopped", "Detenida"),
};

/** Editable question: every field as typed, converted and checked by `toInput`. Choices go one per line. */
export interface DraftQuestion {
  id: string;
  type: SurveyQuestionType;
  prompt: string;
  required: boolean;
  choices: string;
  lowLabel: string;
  highLabel: string;
}

export interface Draft {
  name: string;
  event: string;
  /** Comma-separated; empty means every platform. */
  platforms: string;
  minAppVersion: string;
  sample: string;
  questions: DraftQuestion[];
}

/** The first `q<n>` ID that no question uses yet. */
const nextId = (questions: readonly DraftQuestion[]) => {
  let n = questions.length + 1;
  while (questions.some((q) => q.id === `q${n}`)) n++;
  return `q${n}`;
};

export const blankQuestion = (questions: readonly DraftQuestion[] = []): DraftQuestion => ({
  id: nextId(questions),
  type: "rating",
  prompt: "",
  required: true,
  choices: "",
  lowLabel: "",
  highLabel: "",
});

export const blankDraft = (): Draft => ({
  name: "",
  event: "",
  platforms: "",
  minAppVersion: "",
  sample: "100",
  questions: [blankQuestion()],
});

export const draftOf = (s: SurveyInput): Draft => ({
  name: s.name,
  event: s.targeting.event ?? "",
  platforms: s.targeting.platforms?.join(", ") ?? "",
  minAppVersion: s.targeting.minAppVersion ?? "",
  sample: String(s.targeting.sample),
  questions: s.questions.map((q) => ({
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    required: q.required,
    choices: "choices" in q ? q.choices.join("\n") : "",
    lowLabel: "lowLabel" in q ? (q.lowLabel ?? "") : "",
    highLabel: "highLabel" in q ? (q.highLabel ?? "") : "",
  })),
});

export type Field = "name" | "sample" | "version" | "id" | "prompt" | "choices" | "lowLabel" | "highLabel";
/** The first thing to correct in a draft, and where: the field, and the question it belongs to. */
export interface Problem {
  text: string;
  field?: Field;
  question?: number;
}

/** Converts a draft into the API body, or finds the first problem. */
export const checkDraft = (draft: Draft): { input: SurveyInput } | { problem: Problem } => {
  const problem = (text: string, field?: Field) => ({ problem: { text, field } });
  const name = draft.name.trim();
  if (!name) return problem(tr("Give the survey a name.", "Ponle un nombre a la encuesta."), "name");
  if (draft.questions.length === 0) return problem(tr("Add at least one question.", "Añade al menos una pregunta."));
  const sample = Number(draft.sample);
  if (!Number.isInteger(sample) || sample < 1 || sample > 100)
    return problem(tr("The sample must be from 1 to 100%.", "La muestra debe ser del 1 al 100 %."), "sample");
  const minAppVersion = draft.minAppVersion.trim();
  if (minAppVersion && !VERSION.test(minAppVersion))
    return problem(tr("Use a minimum version such as 2.1.0.", "Usa una versión mínima como 2.1.0."), "version");
  const platforms = [
    ...new Set(
      draft.platforms
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const questions: SurveyQuestion[] = [];
  const ids = new Set<string>();
  for (const [i, q] of draft.questions.entries()) {
    const at = (field: Field, text: string) => ({
      problem: { text: `${tr("Question", "Pregunta")} ${i + 1}: ${text}`, field, question: i },
    });
    const id = q.id.trim();
    if (!QUESTION_ID.test(id))
      return at("id", tr("use an ID of lowercase letters, digits, _ or -.", "usa un ID con minúsculas, números, _ o -."));
    if (ids.has(id)) return at("id", tr("another question already uses this ID.", "otra pregunta ya usa este ID."));
    ids.add(id);
    const prompt = q.prompt.trim();
    if (!prompt) return at("prompt", tr("write the question.", "escribe la pregunta."));
    if (prompt.length > 300) return at("prompt", tr("use at most 300 characters.", "usa como máximo 300 caracteres."));
    switch (q.type) {
      case "rating":
      case "nps": {
        const lowLabel = q.lowLabel.trim();
        const highLabel = q.highLabel.trim();
        if (lowLabel.length > 60 || highLabel.length > 60)
          return at(
            lowLabel.length > 60 ? "lowLabel" : "highLabel",
            tr("labels use at most 60 characters.", "las etiquetas usan como máximo 60 caracteres."),
          );
        questions.push({
          id,
          type: q.type,
          prompt,
          required: q.required,
          ...(lowLabel ? { lowLabel } : {}),
          ...(highLabel ? { highLabel } : {}),
        });
        break;
      }
      case "single":
      case "multiple": {
        const choices = q.choices
          .split("\n")
          .map((c) => c.trim())
          .filter(Boolean);
        if (choices.length < 2 || choices.length > MAX_CHOICES)
          return at("choices", tr("list 2 to 10 choices, one per line.", "escribe de 2 a 10 opciones, una por línea."));
        if (new Set(choices).size !== choices.length) return at("choices", tr("repeat no choice.", "no repitas opciones."));
        if (choices.some((c) => c.length > 100))
          return at("choices", tr("choices use at most 100 characters.", "las opciones usan como máximo 100 caracteres."));
        questions.push({ id, type: q.type, prompt, required: q.required, choices });
        break;
      }
      case "text":
        questions.push({ id, type: "text", prompt, required: q.required });
        break;
    }
  }
  return {
    input: {
      name,
      questions,
      targeting: {
        event: draft.event.trim() || null,
        platforms: platforms.length ? platforms : null,
        minAppVersion: minAppVersion || null,
        sample,
      },
    },
  };
};

/** Converts a draft into the API body, or explains the first problem. */
export const toInput = (draft: Draft): { input: SurveyInput } | { problem: string } => {
  const checked = checkDraft(draft);
  return "problem" in checked ? { problem: checked.problem.text } : checked;
};

/** One line about who gets the survey and when. */
export const describeTargeting = (t: Survey["targeting"]) =>
  [
    t.event
      ? tr(`Shown after ${t.event}`, `Se muestra tras ${t.event}`)
      : tr("Shown any time", "Se muestra en cualquier momento"),
    t.platforms ? t.platforms.join(", ") : tr("all platforms", "todas las plataformas"),
    t.minAppVersion ? tr(`version ${t.minAppVersion} or later`, `versión ${t.minAppVersion} o posterior`) : null,
    t.sample < 100 ? tr(`${t.sample}% of users`, `${t.sample} % de los usuarios`) : null,
  ]
    .filter(Boolean)
    .join(" · ");

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/surveys`;
export const surveyPath = (appId: string, id: string) => `/apps/${appId}/surveys/${encodeURIComponent(id)}`;
