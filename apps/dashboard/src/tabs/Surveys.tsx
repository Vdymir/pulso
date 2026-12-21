import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { Dialog } from "../Dialog.tsx";
import {
  api,
  type Survey,
  type SurveyInput,
  type SurveyQuestion,
  type SurveyQuestionResult,
  type SurveyQuestionType,
  type SurveyResults,
  type SurveyStatus,
  type SurveySummary,
  type SurveyTextPage,
} from "../api.ts";
import { BarList, Tile } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { date, int, pct } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import { useAccess } from "../session.tsx";

// Headless surveys: the app draws them with its own UI, Pulso stores the definitions and the answers.
// Routes: #/apps/:appId/surveys, /new, /:id and /:id/edit. Same limits as apps/server/src/surveys.ts.

const MAX_QUESTIONS = 10;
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

const STATUS_LABEL: Record<SurveyStatus, string> = {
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

/** Converts a draft into the API body, or explains the first problem. */
export const toInput = (draft: Draft): { input: SurveyInput } | { problem: string } => {
  const name = draft.name.trim();
  if (!name) return { problem: tr("Give the survey a name.", "Ponle un nombre a la encuesta.") };
  if (draft.questions.length === 0) return { problem: tr("Add at least one question.", "Añade al menos una pregunta.") };
  const sample = Number(draft.sample);
  if (!Number.isInteger(sample) || sample < 1 || sample > 100)
    return { problem: tr("The sample must be from 1 to 100%.", "La muestra debe ser del 1 al 100 %.") };
  const minAppVersion = draft.minAppVersion.trim();
  if (minAppVersion && !VERSION.test(minAppVersion))
    return { problem: tr("Use a minimum version such as 2.1.0.", "Usa una versión mínima como 2.1.0.") };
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
    const at = (text: string) => ({ problem: `${tr("Question", "Pregunta")} ${i + 1}: ${text}` });
    const id = q.id.trim();
    if (!QUESTION_ID.test(id))
      return at(tr("use an ID of lowercase letters, digits, _ or -.", "usa un ID con minúsculas, números, _ o -."));
    if (ids.has(id)) return at(tr("another question already uses this ID.", "otra pregunta ya usa este ID."));
    ids.add(id);
    const prompt = q.prompt.trim();
    if (!prompt) return at(tr("write the question.", "escribe la pregunta."));
    if (prompt.length > 300) return at(tr("use at most 300 characters.", "usa como máximo 300 caracteres."));
    switch (q.type) {
      case "rating":
      case "nps": {
        const lowLabel = q.lowLabel.trim();
        const highLabel = q.highLabel.trim();
        if (lowLabel.length > 60 || highLabel.length > 60)
          return at(tr("labels use at most 60 characters.", "las etiquetas usan como máximo 60 caracteres."));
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
          return at(tr("list 2 to 10 choices, one per line.", "escribe de 2 a 10 opciones, una por línea."));
        if (new Set(choices).size !== choices.length) return at(tr("repeat no choice.", "no repitas opciones."));
        if (choices.some((c) => c.length > 100))
          return at(tr("choices use at most 100 characters.", "las opciones usan como máximo 100 caracteres."));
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

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/surveys`;
const surveyPath = (appId: string, id: string) => `/apps/${appId}/surveys/${encodeURIComponent(id)}`;

// ───────── Editor ─────────

const QuestionFields = ({
  question: q,
  index,
  count,
  locked,
  onChange,
  onMove,
  onRemove,
}: {
  question: DraftQuestion;
  index: number;
  count: number;
  locked: boolean;
  onChange: (next: DraftQuestion) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) => {
  const set = (next: Partial<DraftQuestion>) => onChange({ ...q, ...next });
  const label = `${tr("Question", "Pregunta")} ${index + 1}`;
  return (
    <fieldset className="card stack" style={{ margin: 0 }} disabled={locked}>
      <legend>{label}</legend>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label className="field">
          <span>{tr("Type", "Tipo")}</span>
          <select value={q.type} onChange={(e) => set({ type: e.target.value as SurveyQuestionType })}>
            {(Object.keys(TYPE_LABEL) as SurveyQuestionType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>ID</span>
          <input value={q.id} maxLength={40} onChange={(e) => set({ id: e.target.value })} />
        </label>
        <label className="row">
          <input type="checkbox" checked={q.required} onChange={(e) => set({ required: e.target.checked })} />
          {tr("Required", "Obligatoria")}
        </label>
      </div>
      <label className="field">
        <span>{tr("Question text", "Texto de la pregunta")}</span>
        <input value={q.prompt} maxLength={300} onChange={(e) => set({ prompt: e.target.value })} />
      </label>
      {(q.type === "single" || q.type === "multiple") && (
        <label className="field">
          <span>{tr("Choices, one per line", "Opciones, una por línea")}</span>
          <textarea rows={4} value={q.choices} onChange={(e) => set({ choices: e.target.value })} />
        </label>
      )}
      {(q.type === "rating" || q.type === "nps") && (
        <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">
            <span>{tr("Low end label (optional)", "Etiqueta del extremo bajo (opcional)")}</span>
            <input value={q.lowLabel} maxLength={60} onChange={(e) => set({ lowLabel: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("High end label (optional)", "Etiqueta del extremo alto (opcional)")}</span>
            <input value={q.highLabel} maxLength={60} onChange={(e) => set({ highLabel: e.target.value })} />
          </label>
        </div>
      )}
      {!locked && (
        <div className="row">
          <button type="button" disabled={index === 0} onClick={() => onMove(-1)}>
            {tr("Move up", "Subir")}
          </button>
          <button type="button" disabled={index === count - 1} onClick={() => onMove(1)}>
            {tr("Move down", "Bajar")}
          </button>
          {count > 1 && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={tr(`Remove ${label.toLowerCase()}`, `Quitar ${label.toLowerCase()}`)}
            >
              {tr("Remove", "Quitar")}
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
};

export const SurveyEditor = ({ appId, survey }: { appId: string; survey: Survey | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (survey ? draftOf(survey) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  // Clients may have cached the questions, so they are frozen once the survey leaves draft.
  const locked = !!survey && survey.status !== "draft";
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  const setQuestions = (questions: DraftQuestion[]) => update({ questions });
  const move = (i: number, by: -1 | 1) => {
    const next = [...draft.questions];
    const [moved] = next.splice(i, 1);
    if (moved) next.splice(i + by, 0, moved);
    setQuestions(next);
  };

  const save = async () => {
    const checked = toInput(draft);
    if ("problem" in checked) return setError(checked.problem);
    setBusy(true);
    setError(null);
    try {
      const saved = await api<Survey>(survey ? `${base(appId)}/${encodeURIComponent(survey.id)}` : base(appId), {
        method: survey ? "PUT" : "POST",
        body: checked.input,
      });
      go(surveyPath(appId, saved.id));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form
      className="card stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 id={titleId}>{survey ? tr("Edit survey", "Editar encuesta") : tr("New survey", "Nueva encuesta")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input value={draft.name} maxLength={100} required onChange={(e) => update({ name: e.target.value })} />
      </label>
      <fieldset className="stack panel">
        <legend>{tr("Who sees it", "Quién la ve")}</legend>
        <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">
            <span>{tr("Trigger event (optional)", "Evento que la abre (opcional)")}</span>
            <input
              value={draft.event}
              maxLength={120}
              placeholder="checkout_completed"
              onChange={(e) => update({ event: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{tr("Platforms (optional)", "Plataformas (opcional)")}</span>
            <input value={draft.platforms} placeholder="ios, android" onChange={(e) => update({ platforms: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("Minimum app version (optional)", "Versión mínima de la app (opcional)")}</span>
            <input
              value={draft.minAppVersion}
              maxLength={40}
              placeholder="2.1.0"
              onChange={(e) => update({ minAppVersion: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{tr("Sample (% of users)", "Muestra (% de usuarios)")}</span>
            <input type="number" min={1} max={100} value={draft.sample} onChange={(e) => update({ sample: e.target.value })} />
          </label>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Without a trigger event the app may show the survey at any time. Each person sees a survey at most once.",
            "Sin evento, la app puede mostrar la encuesta en cualquier momento. Cada persona ve una encuesta como mucho una vez.",
          )}
        </p>
      </fieldset>
      {locked && (
        <div className="notice">
          {tr(
            "This survey has started, so its questions can no longer change. You can still rename it and change who sees it.",
            "Esta encuesta ya empezó, así que sus preguntas no pueden cambiar. Aún puedes renombrarla y cambiar quién la ve.",
          )}
        </div>
      )}
      {draft.questions.map((q, i) => (
        <QuestionFields
          key={i}
          question={q}
          index={i}
          count={draft.questions.length}
          locked={locked}
          onChange={(next) => setQuestions(draft.questions.map((x, j) => (j === i ? next : x)))}
          onMove={(by) => move(i, by)}
          onRemove={() => setQuestions(draft.questions.filter((_, j) => j !== i))}
        />
      ))}
      {!locked && draft.questions.length < MAX_QUESTIONS && (
        <div className="row">
          <button type="button" onClick={() => setQuestions([...draft.questions, blankQuestion(draft.questions)])}>
            {tr("Add question", "Añadir pregunta")}
          </button>
        </div>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" aria-disabled={busy}>
          {busy
            ? tr("Saving…", "Guardando…")
            : survey
              ? tr("Save survey", "Guardar encuesta")
              : tr("Create survey", "Crear encuesta")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => go(survey ? surveyPath(appId, survey.id) : `/apps/${appId}/surveys`)}
        >
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

// ───────── Results ─────────

const share = (count: number, of: number) => (of ? ` (${pct(count / of)})` : "");

const TextAnswers = ({
  appId,
  surveyId,
  questionId,
  first,
}: {
  appId: string;
  surveyId: string;
  questionId: string;
  first: SurveyTextPage;
}) => {
  const [pages, setPages] = useState<SurveyTextPage[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const all = [first, ...pages];
  const cursor = all.at(-1)?.nextCursor;
  const loadMore = async () => {
    if (!cursor || more.busy) return;
    setMore({ busy: true, error: null });
    try {
      const next = await api<SurveyTextPage>(
        `${base(appId)}/${encodeURIComponent(surveyId)}/answers/${encodeURIComponent(questionId)}?cursor=${encodeURIComponent(cursor)}`,
      );
      setPages((p) => [...p, next]);
      setMore({ busy: false, error: null });
    } catch (err) {
      setMore({ busy: false, error: errorText(err) });
    }
  };
  const items = all.flatMap((p) => p.items);
  if (items.length === 0) return <div className="empty">{tr("No answers yet.", "Todavía no hay respuestas.")}</div>;
  return (
    <>
      <ul className="stack" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
        {items.map((a) => (
          <li key={a.id}>
            <div style={{ whiteSpace: "pre-wrap" }}>{a.text}</div>
            <div className="muted small">{[date(a.ts), a.platform, a.appVersion].filter(Boolean).join(" · ")}</div>
          </li>
        ))}
      </ul>
      {more.error && (
        <div className="error-box" role="alert">
          {more.error}
        </div>
      )}
      {cursor && (
        <div className="row">
          <button type="button" aria-disabled={more.busy} onClick={() => void loadMore()}>
            {more.busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
          </button>
        </div>
      )}
    </>
  );
};

/** The counts behind a question's bars. Text answers are what people wrote, so they are never offered. */
const DistributionCsv = <T extends { count: number }>({
  q,
  label,
  rows,
  name,
}: {
  q: { id: string; prompt: string; answered: number };
  label: string;
  rows: T[];
  name: (row: T) => string | number;
}) => (
  <CsvButton
    report={`survey-${q.id}`}
    title={q.prompt}
    rows={rows}
    columns={[
      { key: "v", label, render: name, value: name },
      {
        key: "c",
        label: tr("Answers", "Respuestas"),
        render: (r) => int(r.count),
        value: (r) => r.count,
        extra: [{ label: ratioHeader(tr("Share", "Porcentaje")), value: (r) => (q.answered ? r.count / q.answered : null) }],
      },
    ]}
  />
);

const QuestionResultCard = ({ appId, surveyId, q }: { appId: string; surveyId: string; q: SurveyQuestionResult }) => {
  const answered = tr(`${int(q.answered)} answered`, `${int(q.answered)} respuestas`);
  return (
    <section className="card stack" data-testid={`question-${q.id}`}>
      <div className="card-head">
        <h3 style={{ margin: 0 }}>{q.prompt}</h3>
        <span className="sub">
          {TYPE_LABEL[q.type]} · {answered}
        </span>
        <span className="spacer" />
        {(q.type === "rating" || q.type === "nps") && (
          <DistributionCsv q={q} label={tr("Rating", "Valoración")} rows={q.distribution} name={(d) => d.value} />
        )}
        {(q.type === "single" || q.type === "multiple") && (
          <DistributionCsv q={q} label={tr("Choice", "Opción")} rows={q.choices} name={(c) => c.choice} />
        )}
      </div>
      {q.type === "rating" && (
        <>
          <p style={{ margin: 0 }}>
            {q.average === null
              ? tr("No ratings yet.", "Todavía no hay valoraciones.")
              : tr(`Average ${decimal(q.average, 2)} of 5`, `Media de ${decimal(q.average, 2)} sobre 5`)}
          </p>
          <BarList
            rows={q.distribution}
            label={(d) => String(d.value)}
            value={(d) => d.count}
            format={(v) => `${int(v)}${share(v, q.answered)}`}
            hideZeroBars
          />
        </>
      )}
      {q.type === "nps" && (
        <>
          <div className="grid tiles">
            <Tile label="NPS" value={q.score === null ? "—" : String(q.score)} hint={tr("−100 to 100", "de −100 a 100")} />
            <Tile
              label={tr("Promoters (9–10)", "Promotores (9–10)")}
              value={`${int(q.promoters)}${share(q.promoters, q.answered)}`}
            />
            <Tile label={tr("Passives (7–8)", "Pasivos (7–8)")} value={`${int(q.passives)}${share(q.passives, q.answered)}`} />
            <Tile
              label={tr("Detractors (0–6)", "Detractores (0–6)")}
              value={`${int(q.detractors)}${share(q.detractors, q.answered)}`}
            />
          </div>
          <BarList
            rows={q.distribution}
            label={(d) => String(d.value)}
            value={(d) => d.count}
            format={(v) => `${int(v)}${share(v, q.answered)}`}
            hideZeroBars
          />
        </>
      )}
      {(q.type === "single" || q.type === "multiple") && (
        <BarList
          rows={q.choices}
          label={(c) => c.choice}
          value={(c) => c.count}
          format={(v) => `${int(v)}${share(v, q.answered)}`}
          hideZeroBars
        />
      )}
      {q.type === "text" && <TextAnswers appId={appId} surveyId={surveyId} questionId={q.id} first={q.answers} />}
    </section>
  );
};

export const ResultsView = ({ appId, r }: { appId: string; r: SurveyResults }) => (
  <>
    <section className="card stack" data-testid="survey-outcomes">
      <div className="grid tiles">
        <Tile label={tr("Shown", "Mostrada")} value={int(r.shown)} />
        <Tile label={tr("Completed", "Completada")} value={int(r.completed)} />
        <Tile label={tr("Dismissed", "Descartada")} value={int(r.dismissed)} />
        <Tile
          label={tr("Completion rate", "Tasa de finalización")}
          value={pct(r.completionRate)}
          hint={tr("Completed ÷ shown", "Completadas ÷ mostradas")}
        />
      </div>
    </section>
    {r.questions.map((q) => (
      <QuestionResultCard key={q.id} appId={appId} surveyId={r.survey.id} q={q} />
    ))}
  </>
);

// ───────── One survey ─────────

const SurveyDetail = ({ appId, survey }: { appId: string; survey: Survey }) => {
  const canWrite = useAccess().can("write");
  const path = `${base(appId)}/${encodeURIComponent(survey.id)}`;
  const results = useApi<SurveyResults>(`${path}/results`);
  const [current, setCurrent] = useState(survey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteTitle = useId();

  const change = async (action: "start" | "stop") => {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await api<Survey>(`${path}/${action}`, { method: "POST" }));
      results.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api(path, { method: "DELETE" });
      go(`/apps/${appId}/surveys`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      setDeleting(false);
    }
  };

  return (
    <div className="stack">
      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>
            {current.name} <span className="badge">{STATUS_LABEL[current.status]}</span>
          </h2>
          <a href={`#/apps/${appId}/surveys`}>{tr("All surveys", "Todas las encuestas")}</a>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {describeTargeting(current.targeting)}
          {current.startedAt !== null && ` · ${tr("started", "empezó")} ${date(current.startedAt)}`}
          {current.status === "stopped" &&
            current.stoppedAt !== null &&
            ` · ${tr("stopped", "se detuvo")} ${date(current.stoppedAt)}`}
        </p>
        <ol style={{ margin: 0 }}>
          {current.questions.map((q) => (
            <li key={q.id}>
              {q.prompt}{" "}
              <span className="muted small">
                · {TYPE_LABEL[q.type]}
                {q.required ? ` · ${tr("required", "obligatoria")}` : ""}
              </span>
            </li>
          ))}
        </ol>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {canWrite && (
          <div className="row">
            {current.status !== "active" && (
              <button type="button" className="primary" disabled={busy} onClick={() => void change("start")}>
                {current.status === "draft" ? tr("Start", "Empezar") : tr("Resume", "Reanudar")}
              </button>
            )}
            {current.status === "active" && (
              <button type="button" disabled={busy} onClick={() => void change("stop")}>
                {tr("Stop", "Detener")}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => go(`${surveyPath(appId, current.id)}/edit`)}>
              {tr("Edit", "Editar")}
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>
              {tr("Delete", "Borrar")}
            </button>
          </div>
        )}
      </section>
      {results.error && <div className="error-box">{results.error}</div>}
      {results.data && results.data.survey.id === current.id && <ResultsView appId={appId} r={results.data} />}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${current.name}"?`, `¿Borrar «${current.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
            {tr(
              "The survey and all its answers are deleted. Apps stop receiving it, and answers still queued on devices are dropped. To keep the answers, stop the survey instead.",
              "Se borran la encuesta y todas sus respuestas. Las apps dejan de recibirla y las respuestas que queden pendientes en los dispositivos se descartan. Para conservar las respuestas, detén la encuesta.",
            )}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete survey", "Borrar encuesta")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

const SurveyPage = ({ appId, id, editing }: { appId: string; id: string; editing: boolean }) => {
  const canWrite = useAccess().can("write");
  const isNew = id === "new";
  const { data, error } = useApi<Survey>(isNew ? null : `${base(appId)}/${encodeURIComponent(id)}`);
  if (isNew || editing) {
    if (!canWrite)
      return (
        <div className="notice">
          {tr(
            "Only people who can edit can create or change surveys.",
            "Solo quien puede editar puede crear o cambiar encuestas.",
          )}
        </div>
      );
    if (isNew) return <SurveyEditor appId={appId} survey={null} />;
  }
  if (error) return <div className="error-box">{error}</div>;
  if (!data || data.id !== id) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return editing ? (
    <SurveyEditor key={data.id} appId={appId} survey={data} />
  ) : (
    <SurveyDetail key={data.id} appId={appId} survey={data} />
  );
};

// ───────── List ─────────

const SurveyList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ surveys: SurveySummary[] }>(base(appId));
  const list = data?.surveys;
  // The tab header above already says "Surveys", so the list repeats no heading of its own.
  return (
    <section className="card stack" aria-label={tr("Survey list", "Lista de encuestas")}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Ask short questions inside your app. The SDK delivers each survey to the right people and your app shows it with its own design.",
            "Haz preguntas breves dentro de tu app. El SDK entrega cada encuesta a las personas adecuadas y tu app la muestra con su propio diseño.",
          )}
        </p>
        {canWrite && (
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/surveys/new`)}>
            {tr("New survey", "Nueva encuesta")}
          </button>
        )}
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
        </div>
      )}
      {list && list.length === 0 && <div className="empty">{tr("No surveys yet.", "Todavía no hay encuestas.")}</div>}
      {list && list.length > 0 && (
        <ul className="stack" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {list.map((s) => (
            <li key={s.id}>
              <a href={`#${surveyPath(appId, s.id)}`}>
                <strong>{s.name}</strong>
              </a>{" "}
              <span className="badge">{STATUS_LABEL[s.status]}</span>
              <div className="muted small">
                {tr(
                  `${int(s.counts.shown)} shown · ${int(s.counts.completed)} completed · ${int(s.counts.dismissed)} dismissed`,
                  `${int(s.counts.shown)} mostradas · ${int(s.counts.completed)} completadas · ${int(s.counts.dismissed)} descartadas`,
                )}{" "}
                · {describeTargeting(s.targeting)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export function SurveysTab({ app, sub }: TabProps) {
  if (sub[0]) return <SurveyPage key={sub.join("/")} appId={app.id} id={sub[0]} editing={sub[1] === "edit"} />;
  return <SurveyList appId={app.id} />;
}
