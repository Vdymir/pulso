import { useState } from "react";
import { type PortfolioIncident, QUIET_AFTER } from "./attention.ts";
import { type Column, DataTable } from "./charts.tsx";
import { ago, int } from "./format.ts";
import { type Extra, useApi } from "./hooks.ts";
import { LevelIcon } from "./level.tsx";
import { tr } from "./locale.ts";
import { Loading, Section } from "./section.tsx";

export interface IncidentPage {
  rows: PortfolioIncident[];
  more: boolean;
}

export const incidentsPath = (days: number, filter = "all", page = 0) =>
  `/api/portfolio/incidents?days=${days}&filter=${filter}&page=${page}`;

const status = (r: PortfolioIncident, now: number) =>
  r.status === "regressed" ? (
    <span className="status act">
      <LevelIcon level="act" size={12} />
      {tr("Regressed", "Regresión")}
    </span>
  ) : now - r.lastSeen > QUIET_AFTER ? (
    tr("Open, quiet", "Abierta, en calma")
  ) : (
    tr("Open", "Abierta")
  );

const columns: Column<PortfolioIncident>[] = [
  {
    key: "issue",
    label: tr("Issue", "Incidencia"),
    render: (r) => (
      <a className="go" href={`#/apps/${r.appId}/errors/${r.id}`}>
        {r.type}
      </a>
    ),
  },
  { key: "app", label: "App", render: (r) => r.appName },
  { key: "state", label: tr("Status", "Estado"), render: (r) => status(r, Date.now()) },
  { key: "users", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
  { key: "fatal", label: tr("Crashes", "Cierres"), num: true, render: (r) => int(r.fatal) },
  { key: "events", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.events) },
  { key: "seen", label: tr("Last seen", "Última vez"), num: true, render: (r) => ago(r.lastSeen) },
];

/**
 * Every unresolved issue of every app, ten at a time. `first` is the first page without a filter, which the portfolio
 * already asked for to know what needs attention; the others are requested here.
 */
export function IncidentCenter({ days, first, id }: { days: number; first: Extra<IncidentPage>; id?: string }) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const start = filter === "all" && page === 0;
  const own = useApi<IncidentPage>(start && !first.failed ? null : incidentsPath(days, filter, page));
  const data = start && first.data ? first.data : own.data;
  const waiting = start && !first.failed ? !first.settled || first.stale : own.loading;
  const error = start && !first.failed ? null : own.error;
  const choose = (value: string) => {
    setFilter(value);
    setPage(0);
  };
  return (
    <Section
      id={id}
      title={tr("Incidents", "Incidencias")}
      note={tr(
        "Regressions first, then crashes, then people affected",
        "Primero las regresiones, luego los cierres y las personas afectadas",
      )}
      tools={
        <select
          aria-label={tr("Filter incidents", "Filtrar incidencias")}
          value={filter}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="all">{tr("All unresolved", "Todas sin resolver")}</option>
          <option value="regressed">{tr("Regressions", "Regresiones")}</option>
          <option value="fatal">{tr("With crashes", "Con cierres")}</option>
        </select>
      }
    >
      {error ? (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={own.reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      ) : !data ? (
        <Loading rows={5} />
      ) : (
        <div className={waiting ? "loading" : undefined}>
          {data.rows.length > 0 ? (
            <DataTable rows={data.rows} columns={columns} />
          ) : filter === "all" ? (
            <p className="empty">
              {tr(
                "No unresolved issues had events in this period.",
                "Ninguna incidencia sin resolver tuvo eventos en este periodo.",
              )}
            </p>
          ) : (
            <div className="empty">
              <p>{tr("No incident matches this filter.", "Ninguna incidencia cumple este filtro.")}</p>
              <button type="button" className="more" onClick={() => choose("all")}>
                {tr("Clear filters", "Quitar filtros")}
              </button>
            </div>
          )}
        </div>
      )}
      {(page > 0 || data?.more) && (
        <div className="row pager">
          <button type="button" disabled={waiting || page === 0} onClick={() => setPage(page - 1)}>
            {tr("Previous", "Anterior")}
          </button>
          <span aria-live="polite">{tr(`Page ${page + 1}`, `Página ${page + 1}`)}</span>
          <button type="button" disabled={waiting || !data?.more || !!error} onClick={() => setPage(page + 1)}>
            {tr("Next", "Siguiente")}
          </button>
        </div>
      )}
    </Section>
  );
}
