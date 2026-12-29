// The monitors of a service, and the last results of one of them.
import { api, type CheckResult, type Monitor, type MonitorStatus } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { ago, date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Loading } from "../../section.tsx";
import { History } from "./History.tsx";
import { utcText } from "./incident-text.ts";
import { certificateNeedsLook, certificateText, durationText, intervalText, resultText, unknownText } from "./text.ts";

const MonitorState = ({ monitor: m }: { monitor: Monitor }) => {
  if (m.state === "paused") return tr("Paused", "En pausa");
  if (m.state === "up") return <Level level="ok">{tr("Up", "Activo")}</Level>;
  if (m.state === "down") return <Level level="act">{tr("Down", "Caído")}</Level>;
  return (
    <>
      <Level level="quiet">{tr("Unknown", "Desconocido")}</Level>
      <div className="sub">{unknownText(m.unknownReason)}</div>
    </>
  );
};

export const Results = ({ base, monitor }: { base: string; monitor: Monitor }) => {
  // Asked again when there is a newer result.
  const { data, error } = useApi<MonitorStatus>(
    `${base}/monitors/${encodeURIComponent(monitor.id)}?at=${monitor.checkedAt ?? 0}`,
  );
  const columns: Column<CheckResult>[] = [
    { key: "at", label: tr("Checked", "Comprobado"), render: (r) => date(r.at) },
    { key: "result", label: tr("Result", "Resultado"), render: resultText },
    { key: "time", label: tr("Time", "Tiempo"), num: true, render: durationText },
  ];
  return (
    <div className="monitor-results">
      <h3>{tr(`Last results of ${monitor.name}`, `Últimos resultados de ${monitor.name}`)}</h3>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && <Loading rows={2} />
      ) : data.results.length > 0 ? (
        <DataTable rows={data.results} columns={columns} limit={10} />
      ) : (
        <p className="empty">{tr("It was not checked yet.", "Aún no se ha comprobado.")}</p>
      )}
      <History base={base} monitor={monitor} />
    </div>
  );
};

export const MonitorTable = ({
  base,
  monitors,
  open,
  canManage,
  busy,
  onOpen,
  onEdit,
  onDelete,
  run,
}: {
  base: string;
  monitors: Monitor[];
  /** The monitor whose results are shown. */
  open: string | null;
  canManage: boolean;
  busy: boolean;
  onOpen: (id: string | null) => void;
  onEdit: (monitor: Monitor) => void;
  onDelete: (monitor: Monitor) => void;
  run: (action: () => Promise<unknown>, done: string) => Promise<boolean>;
}) => {
  const columns: Column<Monitor>[] = [
    {
      key: "name",
      label: "Monitor",
      render: (m) => (
        <>
          <strong>{m.name}</strong>
          <div className="sub monitor-address">
            {m.method} {m.url}
          </div>
        </>
      ),
    },
    {
      key: "state",
      label: tr("State", "Estado"),
      render: (m) => (
        <>
          <MonitorState monitor={m} />
          {m.maintenanceUntil && (
            <div className="sub">
              {tr(`In maintenance until ${utcText(m.maintenanceUntil)}`, `En mantenimiento hasta ${utcText(m.maintenanceUntil)}`)}
            </div>
          )}
        </>
      ),
    },
    {
      key: "last",
      label: tr("Last result", "Último resultado"),
      render: (m) =>
        m.lastResult ? (
          <>
            {resultText(m.lastResult)}
            <div className="sub">
              {[m.lastResult.durationMs === null ? null : durationText(m.lastResult), ago(m.lastResult.at)]
                .filter(Boolean)
                .join(", ")}
            </div>
            {m.certificate && certificateNeedsLook(m.certificate) && (
              <div className="sub">
                {tr("Certificate", "Certificado")}: {certificateText(m.certificate)}
              </div>
            )}
          </>
        ) : (
          "—"
        ),
    },
    { key: "interval", label: tr("Check", "Comprobar"), render: (m) => intervalText(m.intervalSeconds) },
    {
      key: "actions",
      label: "",
      render: (m) => (
        <span className="set-row-acts">
          <button
            type="button"
            className="quiet"
            aria-expanded={open === m.id}
            aria-label={tr(`Results of ${m.name}`, `Resultados de ${m.name}`)}
            onClick={() => onOpen(open === m.id ? null : m.id)}
          >
            {tr("Results", "Resultados")}
          </button>
          {canManage && (
            <>
              <button
                type="button"
                className="quiet"
                disabled={busy || m.paused}
                aria-label={tr(`Check ${m.name} now`, `Comprobar ${m.name} ahora`)}
                onClick={() =>
                  void run(
                    () => api(`${base}/monitors/${encodeURIComponent(m.id)}/check`, { method: "POST" }),
                    tr(`Checked ${m.name}.`, `${m.name} comprobado.`),
                  )
                }
              >
                {tr("Check now", "Comprobar")}
              </button>
              <button
                type="button"
                className="quiet"
                aria-label={tr(`Edit ${m.name}`, `Editar ${m.name}`)}
                onClick={() => onEdit(m)}
              >
                {tr("Edit", "Editar")}
              </button>
              <button
                type="button"
                className="quiet danger"
                aria-label={tr(`Delete ${m.name}`, `Borrar ${m.name}`)}
                onClick={() => onDelete(m)}
              >
                {tr("Delete", "Borrar")}
              </button>
            </>
          )}
        </span>
      ),
    },
  ];
  return <DataTable rows={monitors} columns={columns} />;
};
