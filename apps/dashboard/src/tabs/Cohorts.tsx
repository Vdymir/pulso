// Saved dynamic cohorts, shown inside the Users section: a list in its own tab, links beside the people, and one page
// per cohort at #/apps/:appId/users/cohorts/:cohortId (or /new). Members are computed by the server on read.
import "../styles/explore.css";
import type { Cohort } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { ago } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { BackLink, base, cohortPath, listPath } from "./cohorts/common.tsx";
import { CohortEditor } from "./cohorts/CohortEditor.tsx";
import { CohortDetail } from "./cohorts/CohortDetail.tsx";
import { summaryOf } from "./cohorts/conditions.ts";

export { blankDraft, draftOf, toInput, describeCondition } from "./cohorts/conditions.ts";
export { definitionOf, badCondition, CohortEditor } from "./cohorts/CohortEditor.tsx";

/** #/apps/:appId/users/cohorts/:cohortId[/edit], or /new to create one. */
export const CohortPage = ({ appId, cohortId, editing }: { appId: string; cohortId: string; editing: boolean }) => {
  const canWrite = useAccess().can("write");
  const isNew = cohortId === "new";
  const { data, error, reload } = useApi<Cohort>(isNew ? null : `${base(appId)}/${encodeURIComponent(cohortId)}`);
  if ((isNew || editing) && !canWrite)
    return (
      <div className="stack">
        <BackLink appId={appId} />
        <div className="notice">
          {tr(
            "Only people who can edit can create or change cohorts.",
            "Solo quien puede editar puede crear o cambiar cohortes.",
          )}
        </div>
      </div>
    );
  if (isNew) return <CohortEditor appId={appId} cohort={null} />;
  if (error)
    return (
      <div className="stack">
        <BackLink appId={appId} />
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      </div>
    );
  if (!data || data.id !== cohortId) return <Loading rows={8} />;
  return editing ? (
    <CohortEditor key={data.id} appId={appId} cohort={data} />
  ) : (
    <CohortDetail key={data.id} appId={appId} cohort={data} />
  );
};

const ListError = ({ children, retry }: { children: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {children}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const NoCohorts = () => (
  <div className="empty">
    <p>{tr("No cohorts yet.", "Todavía no hay cohortes.")}</p>
    <p>
      {tr(
        "A cohort is a saved group of users, such as those who bought three times this month. Pulso works out who is in it every time you open it.",
        "Una cohorte es un grupo de usuarios guardado, como quienes compraron tres veces este mes. Pulso calcula quién está en ella cada vez que la abres.",
      )}
    </p>
  </div>
);

/** The saved cohorts beside the people, to jump to one. */
export const CohortLinks = ({ appId }: { appId: string }) => {
  const { data, error, reload } = useApi<Cohort[]>(base(appId));
  return (
    <Section
      title={tr("Cohorts", "Cohortes")}
      note={tr("Saved groups of users", "Grupos de usuarios guardados")}
      tools={data && data.length > 0 && <a href={`#${listPath(appId)}`}>{tr("See all", "Ver todas")}</a>}
    >
      {error && <ListError retry={reload}>{error}</ListError>}
      {!data && !error && <Loading rows={3} />}
      {data?.length === 0 && <NoCohorts />}
      {data && data.length > 0 && (
        <ul className="cohort-links">
          {data.slice(0, 8).map((c) => (
            <li key={c.id}>
              <a className="go" href={`#${cohortPath(appId, c.id)}`}>
                {c.name}
              </a>
              <p className="explore-detail">{c.description || summaryOf(c.definition)}</p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
};

export const CohortList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<Cohort[]>(base(appId));
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => go(`${listPath(appId)}/new`)}>
            {tr("New cohort", "Nueva cohorte")}
          </button>
        </PageAction>
      )}
      <Section
        className="cohort-list"
        title={tr("Saved cohorts", "Cohortes guardadas")}
        note={tr(
          "Members are worked out again every time you open one",
          "Los miembros se calculan otra vez cada vez que abres una",
        )}
      >
        {error && <ListError retry={reload}>{error}</ListError>}
        {!data && !error && <Loading rows={5} />}
        {data?.length === 0 && <NoCohorts />}
        {data && data.length > 0 && (
          <DataTable
            rows={data}
            limit={10}
            columns={[
              {
                key: "n",
                label: tr("Cohort", "Cohorte"),
                render: (c) => (
                  <>
                    <a className="go" href={`#${cohortPath(appId, c.id)}`}>
                      {c.name}
                    </a>
                    {c.description && <span className="explore-detail">{c.description}</span>}
                  </>
                ),
              },
              { key: "d", label: tr("Who is in it", "Quién está en ella"), render: (c) => summaryOf(c.definition) },
              {
                key: "a",
                label: tr("Active in", "Activos en"),
                num: true,
                render: (c) => tr(`${c.definition.activeDays} days`, `${c.definition.activeDays} días`),
              },
              { key: "u", label: tr("Updated", "Actualizada"), num: true, render: (c) => ago(c.updatedAt) },
            ]}
          />
        )}
      </Section>
    </>
  );
};
