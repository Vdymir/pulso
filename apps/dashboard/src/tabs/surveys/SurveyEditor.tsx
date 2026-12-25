// Creates or edits a survey.
import { type RefObject, useId, useState } from "react";
import { api, type Survey, type SurveyQuestionType } from "../../api.ts";
import { go } from "../../hooks.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { useFormFocus } from "../Settings.tsx";
import {
  base,
  blankDraft,
  blankQuestion,
  checkDraft,
  type Draft,
  draftOf,
  type DraftQuestion,
  errorText,
  type Field,
  MAX_QUESTIONS,
  type Problem,
  surveyPath,
  TYPE_LABEL,
} from "./draft.ts";

/** What is wrong with one field, under it. The alert at the end of the form says it aloud. */
const FieldProblem = ({ text }: { text: string | null }) =>
  text && (
    <span className="field-error set-problem">
      <LevelIcon level="act" size={12} />
      {text}
    </span>
  );

const QuestionFields = ({
  question: q,
  index,
  count,
  locked,
  problem,
  onChange,
  onMove,
  onRemove,
}: {
  question: DraftQuestion;
  index: number;
  count: number;
  locked: boolean;
  /** Set when the first problem of the form is in this question. */
  problem: Problem | null;
  onChange: (next: DraftQuestion) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) => {
  const set = (next: Partial<DraftQuestion>) => onChange({ ...q, ...next });
  const label = `${tr("Question", "Pregunta")} ${index + 1}`;
  const invalid = (field: Field) => problem?.field === field || undefined;
  const under = (field: Field) => <FieldProblem text={invalid(field) ? (problem?.text ?? null) : null} />;
  return (
    <fieldset className="plain set-question" disabled={locked}>
      <legend>{label}</legend>
      <div className="set-fields">
        <div className="set-wide">
          <label className="field">
            <span>{tr("Question text", "Texto de la pregunta")}</span>
            <input
              value={q.prompt}
              maxLength={300}
              aria-invalid={invalid("prompt")}
              onChange={(e) => set({ prompt: e.target.value })}
            />
          </label>
          {under("prompt")}
        </div>
        <div className="set-line set-top">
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
          <div>
            <label className="field">
              <span>ID</span>
              <input
                value={q.id}
                maxLength={40}
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={invalid("id")}
                onChange={(e) => set({ id: e.target.value })}
              />
            </label>
            {under("id")}
          </div>
          <label className="choice set-inline">
            <input type="checkbox" checked={q.required} onChange={(e) => set({ required: e.target.checked })} />
            <span>{tr("Required", "Obligatoria")}</span>
          </label>
        </div>
        {(q.type === "single" || q.type === "multiple") && (
          <div className="set-wide">
            <label className="field">
              <span>{tr("Choices, one per line", "Opciones, una por línea")}</span>
              <textarea
                rows={4}
                value={q.choices}
                aria-invalid={invalid("choices")}
                onChange={(e) => set({ choices: e.target.value })}
              />
            </label>
            {under("choices")}
          </div>
        )}
        {(q.type === "rating" || q.type === "nps") && (
          <div className="set-line set-top">
            <div>
              <label className="field">
                <span>{tr("Low end label (optional)", "Etiqueta del extremo bajo (opcional)")}</span>
                <input
                  value={q.lowLabel}
                  maxLength={60}
                  aria-invalid={invalid("lowLabel")}
                  onChange={(e) => set({ lowLabel: e.target.value })}
                />
              </label>
              {under("lowLabel")}
            </div>
            <div>
              <label className="field">
                <span>{tr("High end label (optional)", "Etiqueta del extremo alto (opcional)")}</span>
                <input
                  value={q.highLabel}
                  maxLength={60}
                  aria-invalid={invalid("highLabel")}
                  onChange={(e) => set({ highLabel: e.target.value })}
                />
              </label>
              {under("highLabel")}
            </div>
          </div>
        )}
        {!locked && count > 1 && (
          <div className="set-acts set-flush">
            <button type="button" className="quiet" disabled={index === 0} onClick={() => onMove(-1)}>
              {tr("Move up", "Subir")}
            </button>
            <button type="button" className="quiet" disabled={index === count - 1} onClick={() => onMove(1)}>
              {tr("Move down", "Bajar")}
            </button>
            <button
              type="button"
              className="quiet danger"
              onClick={onRemove}
              aria-label={tr(`Remove ${label.toLowerCase()}`, `Quitar ${label.toLowerCase()}`)}
            >
              {tr("Remove", "Quitar")}
            </button>
          </div>
        )}
      </div>
    </fieldset>
  );
};

/** After React has marked the wrong field. */
const focusProblem = (form: RefObject<HTMLFormElement | null>) =>
  setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus());

export const SurveyEditor = ({ appId, survey }: { appId: string; survey: Survey | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (survey ? draftOf(survey) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const titleId = useId();
  const form = useFormFocus();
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
  const invalid = (field: Field) => (error?.question === undefined && error?.field === field) || undefined;
  const under = (field: Field) => <FieldProblem text={invalid(field) ? (error?.text ?? null) : null} />;

  const save = async () => {
    const checked = checkDraft(draft);
    if ("problem" in checked) {
      setError(checked.problem);
      focusProblem(form);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api<Survey>(survey ? `${base(appId)}/${encodeURIComponent(survey.id)}` : base(appId), {
        method: survey ? "PUT" : "POST",
        body: checked.input,
      });
      go(surveyPath(appId, saved.id));
    } catch (err) {
      setError({ text: errorText(err) });
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      className="set-form"
      aria-labelledby={titleId}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <div className="set-fields">
        <h2 id={titleId}>{survey ? tr("Edit survey", "Editar encuesta") : tr("New survey", "Nueva encuesta")}</h2>
        <div className="set-name">
          <label className="field">
            <span>{tr("Name", "Nombre")}</span>
            <input
              value={draft.name}
              maxLength={100}
              required
              aria-invalid={invalid("name")}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          {under("name")}
        </div>
        <fieldset className="plain set-question">
          <legend>{tr("Who sees it", "Quién la ve")}</legend>
          <div className="set-grid">
            <label className="field">
              <span>{tr("Trigger event (optional)", "Evento que la abre (opcional)")}</span>
              <input
                value={draft.event}
                maxLength={120}
                placeholder="checkout_completed"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => update({ event: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{tr("Platforms (optional)", "Plataformas (opcional)")}</span>
              <input
                value={draft.platforms}
                placeholder="ios, android"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => update({ platforms: e.target.value })}
              />
            </label>
            <div>
              <label className="field">
                <span>{tr("Minimum app version (optional)", "Versión mínima de la app (opcional)")}</span>
                <input
                  value={draft.minAppVersion}
                  maxLength={40}
                  placeholder="2.1.0"
                  aria-invalid={invalid("version")}
                  onChange={(e) => update({ minAppVersion: e.target.value })}
                />
              </label>
              {under("version")}
            </div>
            <div>
              <label className="field">
                <span>{tr("Sample (% of users)", "Muestra (% de usuarios)")}</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={draft.sample}
                  aria-invalid={invalid("sample")}
                  onChange={(e) => update({ sample: e.target.value })}
                />
              </label>
              {under("sample")}
            </div>
          </div>
          <p className="sub set-after">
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
            problem={error?.question === i ? error : null}
            onChange={(next) => setQuestions(draft.questions.map((x, j) => (j === i ? next : x)))}
            onMove={(by) => move(i, by)}
            onRemove={() => setQuestions(draft.questions.filter((_, j) => j !== i))}
          />
        ))}
        {!locked && draft.questions.length < MAX_QUESTIONS && (
          <div className="set-acts">
            <button type="button" onClick={() => setQuestions([...draft.questions, blankQuestion(draft.questions)])}>
              {tr("Add question", "Añadir pregunta")}
            </button>
          </div>
        )}
        {error && (
          <div className="error-box" role="alert">
            {error.text}
          </div>
        )}
        <div className="set-acts">
          <button className="primary" aria-disabled={busy}>
            {busy
              ? tr("Saving…", "Guardando…")
              : survey
                ? tr("Save survey", "Guardar encuesta")
                : tr("Create survey", "Crear encuesta")}
          </button>
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => go(survey ? surveyPath(appId, survey.id) : `/apps/${appId}/surveys`)}
          >
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      </div>
    </form>
  );
};
