// Maintenance windows of a service or a monitor. Their times are in UTC, so that everyone reads the same.
import { useState } from "react";
import { api, type MaintenanceWindow, type Service } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { Form } from "./forms.tsx";
import { fromField, toField, utcText, windowTarget } from "./incident-text.ts";
import { useRefresh } from "./refresh.ts";

const HOUR = 3_600_000;

const MaintenanceForm = ({
  base,
  services,
  window: before,
  onDone,
  onCancel,
}: {
  base: string;
  services: Service[];
  window: MaintenanceWindow | null;
  onDone: () => void;
  onCancel: () => void;
}) => {
  const [target, setTarget] = useState(`service:${services[0]?.id ?? ""}`);
  const [now, setNow] = useState(before === null);
  const [start, setStart] = useState(() => toField(before?.startsAt ?? Date.now() + HOUR));
  const [end, setEnd] = useState(() => toField(before?.endsAt ?? Date.now() + 2 * HOUR));
  const [note, setNote] = useState(before?.note ?? "");
  const isActive = before?.state === "active";
  const send = () => {
    // The field has no seconds, and the start of a window that goes on cannot change.
    const startsAt = before && toField(before.startsAt) === start ? before.startsAt : fromField(start);
    const times = { endsAt: fromField(end), note: note.trim() || null };
    if (before)
      return api(`${base}/maintenance/${encodeURIComponent(before.id)}`, {
        method: "PUT",
        body: { startsAt, ...times, revision: before.revision },
      });
    const [kind, id] = [target.slice(0, target.indexOf(":")), target.slice(target.indexOf(":") + 1)];
    return api(`${base}/maintenance`, { method: "POST", body: { [`${kind}Id`]: id, startsAt: now ? null : startsAt, ...times } });
  };
  return (
    <Form
      title={
        before
          ? tr(`Maintenance of ${windowTarget(before)}`, `Mantenimiento de ${windowTarget(before)}`)
          : tr("New maintenance", "Nuevo mantenimiento")
      }
      action={tr("Save maintenance", "Guardar mantenimiento")}
      send={send}
      onDone={onDone}
      onCancel={onCancel}
    >
      {!before && (
        <>
          <label className="field">
            <span>{tr("Of", "De")}</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {services.map((s) => (
                <optgroup key={s.id} label={`${s.name}, ${s.environment}`}>
                  <option value={`service:${s.id}`}>{tr(`All of ${s.name}`, `Todo ${s.name}`)}</option>
                  {s.monitors.map((m) => (
                    <option key={m.id} value={`monitor:${m.id}`}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="choice">
            <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />
            <span>{tr("Starts now", "Empieza ahora")}</span>
          </label>
        </>
      )}
      {!now && !isActive && (
        <label className="field">
          <span>{tr("Start (UTC)", "Inicio (UTC)")}</span>
          <input type="datetime-local" required value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span>{tr("End (UTC)", "Final (UTC)")}</span>
        <input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} />
        <small>{tr(`Now it is ${utcText(Date.now())}`, `Ahora son las ${utcText(Date.now())}`)}</small>
      </label>
      <label className="field">
        <span>{tr("Note (optional)", "Nota (opcional)")}</span>
        <input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Form>
  );
};

const WindowState = ({ window: w }: { window: MaintenanceWindow }) =>
  w.state === "active" ? (
    <Level level="watch">{tr("Active", "Activo")}</Level>
  ) : w.state === "planned" ? (
    tr("Planned", "Planificado")
  ) : (
    tr("Ended", "Terminado")
  );

export const Maintenance = ({ base, services, onChange }: { base: string; services: Service[]; onChange: () => void }) => {
  const { data, error: loadError, reload } = useApi<{ windows: MaintenanceWindow[] }>(`${base}/maintenance`);
  const canManage = useAccess().can("manage");
  const [editing, setEditing] = useState<MaintenanceWindow | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useRefresh(reload);
  const changed = (message: string) => {
    setStatus(message);
    reload();
    onChange();
  };
  const edit = (next: MaintenanceWindow | "new") => {
    setError(null);
    setStatus("");
    setEditing(next);
  };
  const finish = async (w: MaintenanceWindow) => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      await api(`${base}/maintenance/${encodeURIComponent(w.id)}`, { method: "DELETE" });
      changed(
        w.state === "active"
          ? tr("Maintenance ended.", "Mantenimiento terminado.")
          : tr("Maintenance cancelled.", "Mantenimiento cancelado."),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      reload();
    } finally {
      setBusy(false);
    }
  };
  const columns: Column<MaintenanceWindow>[] = [
    {
      key: "target",
      label: tr("Service", "Servicio"),
      render: (w) => (
        <>
          <strong>{windowTarget(w)}</strong>
          {w.note && <div className="sub">{w.note}</div>}
        </>
      ),
    },
    { key: "state", label: tr("State", "Estado"), render: (w) => <WindowState window={w} /> },
    { key: "start", label: tr("Start", "Inicio"), render: (w) => utcText(w.startsAt) },
    { key: "end", label: tr("End", "Final"), render: (w) => utcText(w.endsAt) },
    {
      key: "actions",
      label: "",
      render: (w) =>
        canManage &&
        w.state !== "ended" && (
          <span className="set-row-acts">
            <button
              type="button"
              className="quiet"
              aria-label={tr(`Edit the maintenance of ${windowTarget(w)}`, `Editar el mantenimiento de ${windowTarget(w)}`)}
              onClick={() => edit(w)}
            >
              {tr("Edit", "Editar")}
            </button>
            <button
              type="button"
              className="quiet danger"
              disabled={busy}
              aria-label={
                w.state === "active"
                  ? tr(`End the maintenance of ${windowTarget(w)}`, `Terminar el mantenimiento de ${windowTarget(w)}`)
                  : tr(`Cancel the maintenance of ${windowTarget(w)}`, `Cancelar el mantenimiento de ${windowTarget(w)}`)
              }
              onClick={() => void finish(w)}
            >
              {w.state === "active" ? tr("End now", "Terminar ya") : tr("Cancel", "Cancelar")}
            </button>
          </span>
        ),
    },
  ];
  return (
    <Section
      title={tr("Maintenance", "Mantenimiento")}
      label={tr("Maintenance", "Mantenimiento")}
      tools={
        canManage && (
          <button type="button" disabled={editing !== null} onClick={() => edit("new")}>
            {tr("New maintenance", "Nuevo mantenimiento")}
          </button>
        )
      }
    >
      <div role="status" className={status ? "muted" : "visually-hidden"}>
        {status}
      </div>
      {(error || loadError) && (
        <div className="error-box" role="alert">
          {error || loadError}
        </div>
      )}
      {editing !== null && (
        <MaintenanceForm
          key={editing === "new" ? "new" : editing.id}
          base={base}
          services={services}
          window={editing === "new" ? null : editing}
          onDone={() => {
            setEditing(null);
            changed(tr("Saved.", "Guardado."));
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {!data ? (
        !loadError && <Loading rows={1} />
      ) : data.windows.length > 0 ? (
        <DataTable rows={data.windows} columns={columns} limit={10} />
      ) : (
        <p className="empty">
          {tr(
            "Nothing planned. During maintenance Pulso goes on checking, and notifies nobody until it ends.",
            "Nada planificado. Durante un mantenimiento Pulso sigue comprobando, y no avisa a nadie hasta que termina.",
          )}
        </p>
      )}
    </Section>
  );
};
