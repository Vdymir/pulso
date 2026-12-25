// Headless surveys: the app draws them with its own UI, Pulso stores the definitions and the answers.
// Routes: #/apps/:appId/surveys, /new, /:id and /:id/edit. Same limits as apps/server/src/surveys.ts.
import "../styles/setup.css";
import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { Dialog } from "../Dialog.tsx";
import { api, type Survey, type SurveyResults, type SurveySummary } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { date, int, pct } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { base, describeTargeting, errorText, STATUS_LABEL, surveyPath, TYPE_LABEL } from "./surveys/draft.ts";
import { ResultsView } from "./surveys/ResultsView.tsx";
import { SurveyEditor } from "./surveys/SurveyEditor.tsx";

export { blankQuestion, blankDraft, draftOf, checkDraft, toInput, describeTargeting } from "./surveys/draft.ts";
export { SurveyEditor } from "./surveys/SurveyEditor.tsx";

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
      <p className="set-back">
        <a href={`#/apps/${appId}/surveys`}>{tr("All surveys", "Todas las encuestas")}</a>
      </p>
      <Section
        title={current.name}
        note={
          <>
            <strong>{STATUS_LABEL[current.status]}</strong> · {describeTargeting(current.targeting)}
            {current.startedAt !== null && ` · ${tr("started", "empezó")} ${date(current.startedAt)}`}
            {current.status === "stopped" &&
              current.stoppedAt !== null &&
              ` · ${tr("stopped", "se detuvo")} ${date(current.stoppedAt)}`}
          </>
        }
        tools={
          canWrite && (
            <>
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
              <button type="button" className="quiet danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete", "Borrar")}
              </button>
            </>
          )
        }
      >
        <ol className="set-steps">
          {current.questions.map((q) => (
            <li key={q.id}>
              {q.prompt}{" "}
              <span className="muted">
                · {TYPE_LABEL[q.type]}
                {q.required ? ` · ${tr("required", "obligatoria")}` : ""}
              </span>
            </li>
          ))}
        </ol>
        {error && (
          <div className="error-box set-after" role="alert">
            {error}
          </div>
        )}
      </Section>
      {results.error && (
        <div className="error-box" role="alert">
          {results.error}{" "}
          <button type="button" onClick={results.reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!results.data && !results.error && <Loading height={56} />}
      {results.data && results.data.survey.id === current.id && <ResultsView appId={appId} r={results.data} />}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${current.name}"?`, `¿Borrar «${current.name}»?`)}</h2>
          <p>
            {tr(
              "The survey and all its answers are deleted. Apps stop receiving it, and answers still queued on devices are dropped. To keep the answers, stop the survey instead.",
              "Se borran la encuesta y todas sus respuestas. Las apps dejan de recibirla y las respuestas que queden pendientes en los dispositivos se descartan. Para conservar las respuestas, detén la encuesta.",
            )}
          </p>
          <div className="set-acts">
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
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}
      </div>
    );
  if (!data || data.id !== id) return <Loading height={56} />;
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
  const columns: Column<SurveySummary>[] = [
    {
      key: "n",
      label: tr("Name", "Nombre"),
      render: (s) => (
        <>
          <a className="set-link" href={`#${surveyPath(appId, s.id)}`}>
            {s.name}
          </a>
          <div className="sub">{describeTargeting(s.targeting)}</div>
        </>
      ),
    },
    { key: "s", label: tr("Status", "Estado"), render: (s) => STATUS_LABEL[s.status] },
    {
      key: "a",
      label: tr("Answers", "Respuestas"),
      render: (s) =>
        tr(
          `${int(s.counts.shown)} shown · ${int(s.counts.completed)} completed · ${int(s.counts.dismissed)} dismissed`,
          `${int(s.counts.shown)} mostradas · ${int(s.counts.completed)} completadas · ${int(s.counts.dismissed)} descartadas`,
        ),
    },
    {
      key: "r",
      label: tr("Completion rate", "Tasa de finalización"),
      num: true,
      render: (s) => (s.counts.shown ? pct(s.counts.completed / s.counts.shown) : "—"),
    },
  ];
  return (
    <Section
      title={tr("Survey list", "Lista de encuestas")}
      note={tr("Your app shows them with its own design", "Tu app las muestra con su propio diseño")}
      tools={
        canWrite && (
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/surveys/new`)}>
            {tr("New survey", "Nueva encuesta")}
          </button>
        )
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!list && !error && <Loading height={56} />}
      {list && list.length === 0 && (
        <div className="set-empty">
          <h3>{tr("No surveys yet.", "Todavía no hay encuestas.")}</h3>
          <p>
            {tr(
              "Ask short questions inside your app. The SDK delivers each survey to the right people and your app shows it with its own design.",
              "Haz preguntas breves dentro de tu app. El SDK entrega cada encuesta a las personas adecuadas y tu app la muestra con su propio diseño.",
            )}
          </p>
        </div>
      )}
      {list && list.length > 0 && <DataTable rows={list} columns={columns} />}
    </Section>
  );
};

export function SurveysTab({ app, sub }: TabProps) {
  if (sub[0]) return <SurveyPage key={sub.join("/")} appId={app.id} id={sub[0]} editing={sub[1] === "edit"} />;
  return <SurveyList appId={app.id} />;
}
