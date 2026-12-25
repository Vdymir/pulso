import "../styles/explore.css";
import { type ReactNode, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import type { Report, ReportInput } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { date, int } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { ReportEditor } from "./reports/ReportEditor.tsx";
import { rangeLabel, startingPoints, visibilityName } from "./reports/model.ts";

export { widgetTitle, change, move, blankReport, reportProblem, startingPoints } from "./reports/model.ts";
export { groupWidgets } from "./reports/blocks.tsx";
export { toWidget } from "./reports/WidgetForm.tsx";

const SavedReport = ({ appId, reportId }: { appId: string; reportId: string }) => {
  const { data, error, reload } = useApi<Report>(
    `/api/apps/${encodeURIComponent(appId)}/reports/${encodeURIComponent(reportId)}`,
  );
  const [notice, setNotice] = useState("");
  if (error)
    return (
      <div className="error-box" role="alert">
        {error} <a href={`#/apps/${appId}/reports`}>{tr("All reports", "Todos los informes")}</a>
      </div>
    );
  if (!data || data.id !== reportId) return <Loading rows={4} height={72} />;
  // A new revision starts a fresh draft from what was saved.
  return (
    <ReportEditor
      key={`${data.id}:${data.revision}`}
      appId={appId}
      report={data}
      notice={notice}
      onReload={(message = "") => {
        setNotice(message);
        reload();
      }}
    />
  );
};

/** What each saved report answers: how it is named, who can open it and what it holds. */
const reportColumns = (appId: string): Column<Report>[] => [
  {
    key: "name",
    label: tr("Name", "Nombre"),
    render: (r) => (
      <>
        <a className="go" href={`#/apps/${appId}/reports/${encodeURIComponent(r.id)}`}>
          {r.name}
        </a>
        {r.description && <p className="explore-detail">{r.description}</p>}
      </>
    ),
  },
  {
    key: "visibility",
    label: tr("Who can see it", "Quién puede verlo"),
    render: (r) => (
      <>
        <span>{visibilityName(r.visibility)}</span>
        <span className="muted">
          {" "}
          {r.mine ? tr("by you", "por ti") : r.owner.name && tr(`by ${r.owner.name}`, `por ${r.owner.name}`)}
        </span>
      </>
    ),
  },
  { key: "range", label: tr("Date range", "Rango de fechas"), render: (r) => rangeLabel(r.definition.range) },
  { key: "widgets", label: "Widgets", num: true, render: (r) => int(r.definition.widgets.length) },
  { key: "updated", label: tr("Updated", "Actualizado"), num: true, render: (r) => date(r.updatedAt) },
];

const ReportList = ({ appId, onNew }: { appId: string; onNew: (start: ReportInput | null) => void }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ reports: Report[] }>(`/api/apps/${encodeURIComponent(appId)}/reports`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  const saved = tr("Saved reports", "Informes guardados");
  if (!data)
    return (
      <Section title={saved}>
        <Loading rows={4} height={56} />
      </Section>
    );
  let content: ReactNode;
  if (data.reports.length > 0)
    content = (
      <Section title={saved}>
        <DataTable rows={data.reports} columns={reportColumns(appId)} limit={10} />
      </Section>
    );
  else if (canWrite)
    content = (
      <Section title={tr("Start with one of these", "Empieza con uno de estos")}>
        <p className="explore-lead">
          {tr(
            "No reports yet. A report keeps the figures, trends and lists you look at most on one page, for you or for everyone who can see this app. Nothing is saved until you create it.",
            "Todavía no hay informes. Un informe reúne en una página las cifras, tendencias y listas que más miras, para ti o para todos los que ven esta app. Nada se guarda hasta que lo crees.",
          )}
        </p>
        <div className="report-starts">
          {startingPoints.map((point) => {
            const { name } = point.create();
            return (
              <div key={point.id}>
                <div>
                  <h3>{name}</h3>
                  <p className="sub">{point.shows}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNew(point.create())}
                  aria-label={tr(`Use this: ${name}`, `Usar este: ${name}`)}
                >
                  {tr("Use this", "Usar este")}
                </button>
              </div>
            );
          })}
        </div>
      </Section>
    );
  else
    content = (
      <Section title={saved}>
        <p className="empty">
          {tr(
            "No shared reports yet. People who can edit this app can share theirs here.",
            "Todavía no hay informes compartidos. Quien puede editar esta app puede compartir aquí los suyos.",
          )}
        </p>
      </Section>
    );
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => onNew(null)}>
            {tr("New report", "Nuevo informe")}
          </button>
        </PageAction>
      )}
      {content}
    </>
  );
};

export const ReportsTab = ({ app, sub }: TabProps) => {
  const [start, setStart] = useState<ReportInput | null>(null);
  const id = sub[0];
  if (!id)
    return (
      <ReportList
        appId={app.id}
        onNew={(next) => {
          setStart(next);
          go(`/apps/${app.id}/reports/new`);
        }}
      />
    );
  if (id === "new") return <ReportEditor key="new" appId={app.id} report={null} start={start} onReload={() => undefined} />;
  return <SavedReport key={id} appId={app.id} reportId={id} />;
};
