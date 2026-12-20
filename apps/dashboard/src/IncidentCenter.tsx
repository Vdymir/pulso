import { useState } from "react";
import { DataTable } from "./charts.tsx";
import { ago, int } from "./format.ts";
import { useApi } from "./hooks.ts";
import { tr } from "./locale.ts";

type Incident = {
  appId: string;
  appName: string;
  id: string;
  type: string;
  status: "open" | "regressed";
  users: number;
  fatal: number;
  events: number;
  lastSeen: number;
};

export function IncidentCenter({ days }: { days: number }) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const { data, loading, error, reload } = useApi<{ rows: Incident[]; more: boolean }>(
    `/api/portfolio/incidents?days=${days}&filter=${filter}&page=${page}`,
  );
  return (
    <section className="card">
      <div className="card-head">
        <h2>{tr("Incident center", "Centro de incidencias")}</h2>
        <select
          aria-label={tr("Filter incidents", "Filtrar incidencias")}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(0);
          }}
        >
          <option value="all">{tr("All unresolved", "Todas sin resolver")}</option>
          <option value="regressed">{tr("Regressions", "Regresiones")}</option>
          <option value="fatal">{tr("With crashes", "Con fallos fatales")}</option>
        </select>
      </div>
      <p className="muted">
        {tr(
          "Regressions first, then fatal events and distinct known users in the selected period.",
          "Primero las regresiones, luego los eventos fatales y los usuarios identificables del periodo seleccionado.",
        )}
      </p>
      {error ? (
        <div role="alert">
          {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
        </div>
      ) : loading || !data ? (
        <p role="status">{tr("Loading…", "Cargando…")}</p>
      ) : data.rows.length === 0 ? (
        <p>{tr("No matching incidents.", "Sin incidencias para este filtro.")}</p>
      ) : (
        <DataTable
          rows={data.rows}
          columns={[
            { key: "app", label: "App", render: (r) => r.appName },
            {
              key: "issue",
              label: tr("Issue", "Incidencia"),
              render: (r) => <a href={`#/apps/${r.appId}/errors/${r.id}`}>{r.type}</a>,
            },
            {
              key: "state",
              label: tr("Status", "Estado"),
              render: (r) => (r.status === "regressed" ? <strong>{tr("Regressed", "Regresión")}</strong> : tr("Open", "Abierta")),
            },
            { key: "users", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
            { key: "fatal", label: tr("Fatal", "Fatales"), num: true, render: (r) => int(r.fatal) },
            { key: "events", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.events) },
            { key: "seen", label: tr("Last seen", "Última vez"), render: (r) => ago(r.lastSeen) },
          ]}
        />
      )}
      {(page > 0 || data?.more) && (
        <div className="row">
          <button disabled={loading || page === 0} onClick={() => setPage(page - 1)}>
            {tr("Previous", "Anterior")}
          </button>
          <span>{page + 1}</span>
          <button disabled={loading || !data?.more || !!error} onClick={() => setPage(page + 1)}>
            {tr("Next", "Siguiente")}
          </button>
        </div>
      )}
    </section>
  );
}
