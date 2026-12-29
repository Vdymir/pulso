// The outages of the monitored services: a list, the open ones first.
import { useState } from "react";
import { api, type ServiceIncident, type ServiceIncidents } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { endText, reasonsText, startText } from "./incident-text.ts";
import { useRefresh } from "./refresh.ts";
import { spanText } from "./text.ts";

export const IncidentState = ({ incident: x }: { incident: ServiceIncident }) => {
  if (x.state === "ended")
    return x.endReason === "recovered" ? <Level level="ok">{endText("recovered")}</Level> : tr("Ended", "Terminado");
  if (x.state === "unknown") return <Level level="quiet">{tr("Unknown", "Desconocido")}</Level>;
  return <Level level="act">{tr("Down", "Caído")}</Level>;
};
export const incidentUrl = (appId: string, id: string) =>
  `#/apps/${encodeURIComponent(appId)}/services/incidents/${encodeURIComponent(id)}`;

export const Incidents = ({ appId, base }: { appId: string; base: string }) => {
  const { data, error, reload } = useApi<ServiceIncidents>(`${base}/service-incidents?limit=10`);
  const [older, setOlder] = useState<{ rows: ServiceIncident[]; next: string | null } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useRefresh(reload);
  const next = older ? older.next : (data?.next ?? null);
  const more = async () => {
    setBusy(true);
    setMoreError(null);
    try {
      const page = await api<ServiceIncidents>(
        `${base}/service-incidents?state=ended&limit=20&before=${encodeURIComponent(next!)}`,
      );
      setOlder({ rows: [...(older?.rows ?? []), ...page.incidents], next: page.next });
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  // While older ones are on screen, one that just ended may be in both lists.
  const seen = new Set(data?.incidents.map((x) => x.id));
  const rows = [...(data?.incidents ?? []), ...(older?.rows ?? []).filter((x) => !seen.has(x.id))];
  const columns: Column<ServiceIncident>[] = [
    {
      key: "service",
      label: tr("Service", "Servicio"),
      render: (x) => (
        <>
          <a className="go" href={incidentUrl(appId, x.id)}>
            {x.service}
          </a>
          <div className="sub">
            {x.environment}, {x.monitor}
          </div>
        </>
      ),
    },
    {
      key: "state",
      label: tr("State", "Estado"),
      render: (x) => (
        <>
          <IncidentState incident={x} />
          {x.state !== "ended" && x.acknowledged && (
            <div className="sub">{tr(`Acknowledged by ${x.acknowledged.by}`, `Reconocido por ${x.acknowledged.by}`)}</div>
          )}
          {x.inMaintenance && <div className="sub">{tr("Began in maintenance", "Empezó en mantenimiento")}</div>}
        </>
      ),
    },
    {
      key: "times",
      label: tr("From", "Desde"),
      render: (x) => (
        <>
          {startText(x)}
          {x.endedAt !== null && <div className="sub">{tr(`to ${date(x.endedAt)}`, `hasta ${date(x.endedAt)}`)}</div>}
        </>
      ),
    },
    { key: "down", label: tr("Down for", "Caído durante"), num: true, render: (x) => spanText(x.downMs) },
    { key: "why", label: tr("Why", "Motivo"), render: reasonsText },
  ];
  return (
    <Section
      title={tr("Incidents", "Incidentes")}
      label={tr("Incidents", "Incidentes")}
      note={data && data.open > 0 ? tr(`${data.open} open`, `${data.open} sin terminar`) : undefined}
    >
      {(error || moreError) && (
        <div className="error-box" role="alert">
          {error || moreError}{" "}
          {error && (
            <button type="button" onClick={reload}>
              {tr("Retry", "Reintentar")}
            </button>
          )}
        </div>
      )}
      {!data ? (
        !error && <Loading rows={2} />
      ) : rows.length === 0 ? (
        <p className="empty">
          {tr(
            "No incidents. One appears here when a monitor is down, with several failures in a row.",
            "Sin incidentes. Aquí aparece uno cuando un monitor se cae, con varios fallos seguidos.",
          )}
        </p>
      ) : (
        <DataTable rows={rows} columns={columns} />
      )}
      {next !== null && (
        <div className="set-acts">
          <button type="button" disabled={busy} onClick={() => void more()}>
            {busy ? tr("Loading…", "Cargando…") : tr("Show older", "Ver anteriores")}
          </button>
        </div>
      )}
    </Section>
  );
};
