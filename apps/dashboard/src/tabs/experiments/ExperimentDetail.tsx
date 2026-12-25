// One saved experiment: its state, actions and results.
import { useId, useState } from "react";
import { api, type ExperimentResults, type ExperimentStatus, type SavedExperiment } from "../../api.ts";
import { Dialog } from "../../Dialog.tsx";
import { date } from "../../format.ts";
import { go, useApi } from "../../hooks.ts";
import { decimal, tr } from "../../locale.ts";
import { Loading } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { BackLink, base, errorText, experimentPath, Problem, stateText } from "./common.tsx";
import { inputOf } from "./draft.ts";
import { ResultsView } from "./ResultsView.tsx";

export const ExperimentDetail = ({ appId, experiment, days }: { appId: string; experiment: SavedExperiment; days: number }) => {
  const canWrite = useAccess().can("write");
  const path = `${base(appId)}/${encodeURIComponent(experiment.id)}`;
  const results = useApi<ExperimentResults>(`${path}/results?days=${days}`);
  const [current, setCurrent] = useState(experiment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteTitle = useId();

  const setStatus = async (status: ExperimentStatus) => {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await api<SavedExperiment>(path, { method: "PUT", body: inputOf(current, status) }));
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
      go(`/apps/${appId}/experiments`);
    } catch (err) {
      setError(errorText(err));
      setDeleting(false);
      setBusy(false);
    }
  };
  const split = current.variants.map((v) => `${v.name} ${decimal(v.weight, Number.isInteger(v.weight) ? 0 : 1)}`).join(" / ");

  return (
    <div className="stack">
      <div className="explore-intro">
        <BackLink appId={appId} />
        <div className="explore-head">
          <h2 className="explore-title">{current.name}</h2>
          {canWrite && (
            <span className="explore-actions">
              {current.status !== "running" && (
                <button type="button" className="primary" disabled={busy} onClick={() => void setStatus("running")}>
                  {current.status === "draft" ? tr("Start", "Empezar") : tr("Resume", "Reanudar")}
                </button>
              )}
              {current.status === "running" && (
                <button type="button" disabled={busy} onClick={() => void setStatus("stopped")}>
                  {tr("Stop", "Detener")}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => go(`${experimentPath(appId, current.id)}/edit`)}>
                {tr("Edit", "Editar")}
              </button>
              <button type="button" className="quiet explore-danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete", "Borrar")}
              </button>
            </span>
          )}
        </div>
        {current.hypothesis && <p className="explore-lead">{current.hypothesis}</p>}
        <p className="sub">
          <code>{current.key}</code>, {tr("goal", "objetivo")} <code>{current.goal}</code>
          {current.windowHours !== null &&
            tr(`, counted for ${current.windowHours} hours`, `, contado durante ${current.windowHours} horas`)}
          . {tr(`Split ${split}`, `Reparto ${split}`)}
          {current.control !== "control" && tr(`, control is ${current.control}`, `, el control es ${current.control}`)}.
        </p>
        <p className="sub">
          {stateText(current)}
          {current.start !== null && `. ${tr("Planned start", "Inicio previsto")} ${date(current.start)}`}
          {current.end !== null && `. ${tr("Planned end", "Fin previsto")} ${date(current.end)}`}.
        </p>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </div>
      {results.error && <Problem retry={results.reload}>{results.error}</Problem>}
      {!results.data && !results.error && (
        <div className="sec">
          <Loading rows={3} height={96} />
        </div>
      )}
      {results.data && (
        <div className={`stack experiment-results${results.loading ? " loading" : ""}`}>
          <ResultsView r={results.data} />
        </div>
      )}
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
              "Only the experiment definition is deleted. The flag and the exposure events stay as they are.",
              "Solo se borra la definición del experimento. El flag y los eventos de exposición no cambian.",
            )}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete experiment", "Borrar experimento")}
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
