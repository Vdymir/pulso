// What happened outside the app, written down by hand. Pulso cannot detect it.
import { type FormEvent, useId, useState } from "react";
import { api, type ExternalIncident } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { date, platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useFormFocus } from "../Settings.tsx";

/** For a `datetime-local` field, in the time zone of the browser. */
const fieldTime = (ts: number | null) => {
  if (ts === null) return "";
  const local = new Date(ts - new Date(ts).getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};

const IncidentForm = ({
  path,
  incident,
  platforms,
  onDone,
  onCancel,
}: {
  path: string;
  incident: ExternalIncident | null;
  platforms: string[];
  onDone: () => void;
  onCancel: () => void;
}) => {
  const [title, setTitle] = useState(incident?.title ?? "");
  const [from, setFrom] = useState(() => fieldTime(incident?.startedAt ?? Date.now()));
  const [to, setTo] = useState(() => fieldTime(incident?.endedAt ?? null));
  const [platform, setPlatform] = useState(incident?.platform ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useFormFocus();
  const heading = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const startedAt = new Date(from).getTime();
    const endedAt = to ? new Date(to).getTime() : null;
    if (endedAt !== null && endedAt < startedAt) {
      setError(tr("The end must not be before the start.", "El fin no puede ser anterior al inicio."));
      return;
    }
    setBusy(true);
    try {
      await api(incident ? `${path}/${encodeURIComponent(incident.id)}` : path, {
        method: incident ? "PUT" : "POST",
        body: { title: title.trim(), startedAt, endedAt, platform: platform || null },
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const known = [...new Set([...platforms, ...(incident?.platform ? [incident.platform] : [])])];
  return (
    <form ref={form} className="set-form" aria-labelledby={heading} onSubmit={(e) => void submit(e)}>
      <h3 id={heading}>{incident ? tr("Edit incident", "Editar incidencia") : tr("New incident", "Nueva incidencia")}</h3>
      <div className="compare-fields">
        <label className="field">
          <span>{tr("What happened", "Qué pasó")}</span>
          <input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span>{tr("Start", "Inicio")}</span>
          <input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          <span>{tr("End, if it is over", "Fin, si ya terminó")}</span>
          <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="field">
          <span>{tr("Platform", "Plataforma")}</span>
          <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="">{tr("All", "Todas")}</option>
            {known.map((id) => (
              <option key={id} value={id}>
                {platformName(id)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : tr("Save incident", "Guardar incidencia")}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

export const Incidents = ({
  appId,
  platforms,
  canWrite,
  onChange,
}: {
  appId: string;
  platforms: string[];
  canWrite: boolean;
  /** An incident changes what is recommended. */
  onChange: () => void;
}) => {
  const path = `/api/apps/${encodeURIComponent(appId)}/external-incidents`;
  const { data, error, reload } = useApi<{ incidents: ExternalIncident[] }>(path);
  const [editing, setEditing] = useState<ExternalIncident | "new" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const changed = () => {
    setEditing(null);
    reload();
    onChange();
  };
  const remove = (incident: ExternalIncident) => {
    setFailure(null);
    api(`${path}/${encodeURIComponent(incident.id)}`, { method: "DELETE" }).then(changed, (e: unknown) =>
      setFailure(e instanceof Error ? e.message : String(e)),
    );
  };
  const columns: Column<ExternalIncident>[] = [
    { key: "title", label: tr("Incident", "Incidencia"), render: (x) => <strong>{x.title}</strong> },
    {
      key: "platform",
      label: tr("Platform", "Plataforma"),
      render: (x) => (x.platform ? platformName(x.platform) : tr("All", "Todas")),
    },
    { key: "from", label: tr("Start", "Inicio"), render: (x) => date(x.startedAt) },
    { key: "to", label: tr("End", "Fin"), render: (x) => (x.endedAt === null ? tr("Ongoing", "En curso") : date(x.endedAt)) },
    ...(canWrite
      ? [
          {
            key: "actions",
            label: "",
            render: (x: ExternalIncident) => (
              <span className="set-row-acts">
                <button
                  type="button"
                  className="quiet"
                  aria-label={tr(`Edit ${x.title}`, `Editar ${x.title}`)}
                  onClick={() => setEditing(x)}
                >
                  {tr("Edit", "Editar")}
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={tr(`Delete ${x.title}`, `Borrar ${x.title}`)}
                  onClick={() => remove(x)}
                >
                  {tr("Delete", "Borrar")}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];
  return (
    <Section
      title={tr("Incidents outside the app", "Incidencias externas a la app")}
      note={tr("Outages of a provider, attacks, campaigns", "Caídas de un proveedor, ataques, campañas")}
      tools={
        canWrite && (
          <button type="button" hidden={editing !== null} onClick={() => setEditing("new")}>
            {tr("Add incident", "Añadir incidencia")}
          </button>
        )
      }
    >
      {editing !== null && (
        <IncidentForm
          key={editing === "new" ? "new" : editing.id}
          path={path}
          incident={editing === "new" ? null : editing}
          platforms={platforms}
          onDone={changed}
          onCancel={() => setEditing(null)}
        />
      )}
      {(failure ?? error) && (
        <div className="error-box" role="alert">
          {failure ?? error}
        </div>
      )}
      {!data ? (
        !error && <Loading rows={1} />
      ) : data.incidents.length > 0 ? (
        <DataTable rows={data.incidents} columns={columns} limit={10} />
      ) : (
        <p className="empty">
          {tr(
            "Nobody wrote one down. Pulso cannot detect them, so this does not mean that nothing happened.",
            "Nadie ha anotado ninguna. Pulso no puede detectarlas, así que esto no significa que no pasara nada.",
          )}
        </p>
      )}
    </Section>
  );
};
