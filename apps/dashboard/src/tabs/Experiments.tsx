// The Experiments tab: saved experiments (list, editor and results with the SRM check and verdict) at
// #/apps/:appId/experiments[/new | /:id | /:id/edit], and the ad-hoc comparison of any flag below the list.
import "../styles/explore.css";
import type { SavedExperiment } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable } from "../charts.tsx";
import { go, useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { BackLink, base, experimentPath, Problem, stateText } from "./experiments/common.tsx";
import { ExperimentEditor } from "./experiments/ExperimentEditor.tsx";
import { ExperimentDetail } from "./experiments/ExperimentDetail.tsx";
import { AdHoc } from "./experiments/AdHoc.tsx";

export { type ExperimentResult } from "./experiments/common.tsx";
export { blankDraft, flagVariants, toInput } from "./experiments/draft.ts";
export { intervalScale, intervalTone } from "./experiments/intervals.tsx";
export { callText } from "./experiments/Verdict.tsx";

/** #/apps/:appId/experiments/:id[/edit], or /new to create one. */
const ExperimentPage = ({ appId, id, editing, days }: { appId: string; id: string; editing: boolean; days: number }) => {
  const canWrite = useAccess().can("write");
  const isNew = id === "new";
  const { data, error, reload } = useApi<SavedExperiment>(isNew ? null : `${base(appId)}/${encodeURIComponent(id)}`);
  if ((isNew || editing) && !canWrite)
    return (
      <div className="notice">
        {tr(
          "Only people who can edit can create or change experiments.",
          "Solo quien puede editar puede crear o cambiar experimentos.",
        )}
      </div>
    );
  if (isNew) return <ExperimentEditor appId={appId} experiment={null} />;
  if (error)
    return (
      <>
        <BackLink appId={appId} />
        <Problem retry={reload}>{error}</Problem>
      </>
    );
  if (!data || data.id !== id) return <Loading rows={4} height={72} />;
  return editing ? (
    <ExperimentEditor key={data.id} appId={appId} experiment={data} />
  ) : (
    <ExperimentDetail key={data.id} appId={appId} experiment={data} days={days} />
  );
};

const listColumns = (appId: string): Column<SavedExperiment>[] => [
  {
    key: "name",
    label: tr("Experiment", "Experimento"),
    render: (e) => (
      <>
        <a className="go" href={`#${experimentPath(appId, e.id)}`}>
          {e.name}
        </a>
        {e.hypothesis && <p className="explore-detail">{e.hypothesis}</p>}
      </>
    ),
  },
  { key: "state", label: tr("State", "Estado"), render: (e) => stateText(e) },
  { key: "key", label: "Flag", render: (e) => <code>{e.key}</code> },
  { key: "goal", label: tr("Goal", "Objetivo"), render: (e) => <code>{e.goal}</code> },
  { key: "variants", label: tr("Variants", "Variantes"), render: (e) => e.variants.map((v) => v.name).join(" / ") },
];

const ExperimentList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ experiments: SavedExperiment[] }>(base(appId));
  const list = data?.experiments;
  const running = tr("Running", "En curso");
  const groups = [
    { title: running, rows: list?.filter((e) => e.status === "running") },
    { title: tr("Not started", "Sin empezar"), rows: list?.filter((e) => e.status === "draft") },
    { title: tr("Finished", "Terminados"), rows: list?.filter((e) => e.status === "stopped") },
  ];
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/experiments/new`)}>
            {tr("New experiment", "Nuevo experimento")}
          </button>
        </PageAction>
      )}
      {error && <Problem retry={reload}>{error}</Problem>}
      {!data && !error && (
        <Section title={running}>
          <Loading rows={3} height={56} />
        </Section>
      )}
      {list?.length === 0 && (
        <Section title={tr("Saved experiments", "Experimentos guardados")}>
          <div className="empty">
            <p>{tr("No saved experiments yet.", "Todavía no hay experimentos guardados.")}</p>
            <p>
              {tr(
                "A saved experiment keeps its flag, variants, expected split, goal and run dates, checks the traffic split and only calls a result when the data is mature.",
                "Un experimento guardado conserva su flag, variantes, reparto esperado, objetivo y fechas, comprueba el reparto del tráfico y solo da un resultado cuando los datos son suficientes.",
              )}
            </p>
          </div>
        </Section>
      )}
      {groups.map(
        ({ title, rows }) =>
          rows &&
          rows.length > 0 && (
            <Section key={title} title={title} className="experiment-list">
              <DataTable rows={rows} columns={listColumns(appId)} limit={10} />
            </Section>
          ),
      )}
    </>
  );
};

export function ExperimentsTab({ app, days, sub }: TabProps) {
  if (sub[0]) return <ExperimentPage key={sub.join("/")} appId={app.id} id={sub[0]} editing={sub[1] === "edit"} days={days} />;
  return (
    <div className="stack">
      <ExperimentList appId={app.id} />
      <AdHoc app={app} days={days} />
    </div>
  );
}
