import "../styles/setup.css";
import "./services/services.css";
import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api, type Monitor, type Service, type ServicesState } from "../api.ts";
import { Dialog } from "../Dialog.tsx";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { BackendTraces } from "./services/BackendTraces.tsx";
import { BackendLogs } from "./services/BackendLogs.tsx";
import { tracesLink } from "./services/backend-text.ts";
import { logsLink } from "./services/log-text.ts";
import { MonitorForm, ServiceForm } from "./services/forms.tsx";
import { IncidentDetail } from "./services/IncidentDetail.tsx";
import { Incidents } from "./services/Incidents.tsx";
import { Maintenance } from "./services/Maintenance.tsx";
import { MonitorTable, Results } from "./services/MonitorTable.tsx";
import { TelemetryForm } from "./services/TelemetryForm.tsx";
import { useRefresh } from "./services/refresh.ts";

type Editing = { service: Service | null; monitor?: Monitor | null; telemetry?: true } | null;
interface Target {
  path: string;
  name: string;
  /** The monitors that go with a service. */
  monitors: number;
}

/** Backend services by environment, and what their monitors say (protocol/monitors.md). */
export const ServicesTab = ({ app, sub }: Pick<TabProps, "app"> & Partial<Pick<TabProps, "sub">>) => {
  const base = `/api/apps/${encodeURIComponent(app.id)}`;
  const [view, id] = sub ?? [];
  if (view === "traces") return <BackendTraces appId={app.id} base={base} query={id ?? ""} />;
  if (view === "logs") return <BackendLogs appId={app.id} base={base} query={id ?? ""} />;
  return view === "incidents" && id ? (
    <IncidentDetail key={id} appId={app.id} base={base} id={id} />
  ) : (
    <AllServices appId={app.id} base={base} />
  );
};

const AllServices = ({ appId, base }: { appId: string; base: string }) => {
  const { data, error: loadError, reload } = useApi<ServicesState>(`${base}/services`);
  const canManage = useAccess().can("manage");
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<Target | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deleteTitle = useId();

  useRefresh(reload);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      await action();
      setStatus(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  };
  const edit = (next: Editing) => {
    setError(null);
    setStatus("");
    setEditing(next);
  };
  const saved = () => {
    setEditing(null);
    setStatus(tr("Saved.", "Guardado."));
    reload();
  };
  const cancel = () => setEditing(null);
  const askToDelete = (target: Target) => {
    setError(null);
    setStatus("");
    setDeleting(target);
  };
  const remove = async (target: Target) => {
    const done = await run(
      () => api(target.path, { method: "DELETE" }),
      tr(`Deleted ${target.name}.`, `${target.name} borrado.`),
    );
    if (done) setDeleting(null);
  };
  /** Of a service, of one of its monitors when `monitor` is given, null being a new one, or what links it to the app. */
  const isEditing = (service: Service, what: "service" | "monitor" | "telemetry") =>
    editing?.service?.id === service.id &&
    (editing.telemetry ? "telemetry" : editing.monitor === undefined ? "service" : "monitor") === what;

  return (
    <div className="stack">
      {canManage && data && (
        <PageAction>
          <button type="button" className="primary" disabled={editing !== null} onClick={() => edit({ service: null })}>
            {tr("New service", "Nuevo servicio")}
          </button>
        </PageAction>
      )}
      <p className="muted">
        {tr(
          "Pulso asks these URLs from its own server, so it cannot tell when that server is down. To be notified, create a rule for services in ",
          "Pulso consulta estas URL desde su propio servidor, así que no puede saber si ese servidor se cae. Para recibir avisos, crea una regla de servicios en ",
        )}
        <a href={`#/apps/${encodeURIComponent(appId)}/alerts`}>{tr("Alerts", "Alertas")}</a>.{" "}
        <a href={tracesLink(appId)}>{tr("Traces of your backends", "Trazas de tus backends")}</a>.{" "}
        <a href={logsLink(appId)}>{tr("Logs of your backends", "Registros de tus backends")}</a>
      </p>
      {data && !data.monitoring.enabled && (
        <div className="notice" role="status">
          {tr(
            "Whoever runs this server turned monitoring off (PULSO_MONITORS=off). Nothing is checked.",
            "Quien administra este servidor desactivó la monitorización (PULSO_MONITORS=off). No se comprueba nada.",
          )}
        </div>
      )}
      <div role="status" className={status ? "muted" : "visually-hidden"}>
        {status}
      </div>
      {error && !deleting && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {loadError && (
        <div className="error-box" role="alert">
          {loadError} {data && tr("What you see may be out of date.", "Lo que ves puede estar desactualizado.")}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {editing?.service === null && <ServiceForm base={base} service={null} onDone={saved} onCancel={cancel} />}
      {!data
        ? !loadError && <Loading />
        : data.services.length === 0
          ? editing === null && (
              <p className="empty">
                {canManage
                  ? tr(
                      "No services yet. Add the backend that this app uses, and then a monitor that checks its URL.",
                      "Aún no hay servicios. Añade el backend que usa esta app y luego un monitor que compruebe su URL.",
                    )
                  : tr("No services yet. An admin can add them.", "Aún no hay servicios. Puede añadirlos un administrador.")}
              </p>
            )
          : data.services.map((service) => {
              const shown = service.monitors.find((m) => m.id === open);
              return (
                <Section
                  key={service.id}
                  title={service.name}
                  note={service.environment}
                  label={`${service.name}, ${service.environment}`}
                  tools={
                    <>
                      <a
                        href={tracesLink(appId, { environment: service.environment, service: service.name })}
                        aria-label={tr(`Traces of ${service.name}`, `Trazas de ${service.name}`)}
                      >
                        {tr("Traces", "Trazas")}
                      </a>
                      <a
                        href={logsLink(appId, { environment: service.environment, service: service.name })}
                        aria-label={tr(`Logs of ${service.name}`, `Registros de ${service.name}`)}
                      >
                        {tr("Logs", "Registros")}
                      </a>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            aria-label={tr(`Add a monitor to ${service.name}`, `Añadir un monitor a ${service.name}`)}
                            onClick={() => edit({ service, monitor: null })}
                          >
                            {tr("Add monitor", "Añadir monitor")}
                          </button>
                          <button
                            type="button"
                            aria-label={tr(`Link ${service.name} to the app`, `Unir ${service.name} con la app`)}
                            onClick={() => edit({ service, telemetry: true })}
                          >
                            {tr("Link to the app", "Unir con la app")}
                          </button>
                          <button
                            type="button"
                            aria-label={tr(`Edit service ${service.name}`, `Editar el servicio ${service.name}`)}
                            onClick={() => edit({ service })}
                          >
                            {tr("Edit", "Editar")}
                          </button>
                          <button
                            type="button"
                            aria-label={tr(`Delete service ${service.name}`, `Borrar el servicio ${service.name}`)}
                            onClick={() =>
                              askToDelete({
                                path: `${base}/services/${encodeURIComponent(service.id)}`,
                                name: service.name,
                                monitors: service.monitors.length,
                              })
                            }
                          >
                            {tr("Delete", "Borrar")}
                          </button>
                        </>
                      )}
                    </>
                  }
                >
                  {isEditing(service, "service") && (
                    <ServiceForm base={base} service={service} onDone={saved} onCancel={cancel} />
                  )}
                  {isEditing(service, "monitor") && (
                    <MonitorForm
                      key={editing?.monitor?.id ?? "new"}
                      base={base}
                      service={service}
                      monitor={editing?.monitor ?? null}
                      limits={data.monitoring.limits}
                      onDone={saved}
                      onCancel={cancel}
                    />
                  )}
                  {isEditing(service, "telemetry") && (
                    <TelemetryForm base={base} service={service} onDone={saved} onCancel={cancel} />
                  )}
                  {service.monitors.length > 0 ? (
                    <MonitorTable
                      base={base}
                      monitors={service.monitors}
                      open={open}
                      canManage={canManage}
                      busy={busy || !data.monitoring.enabled}
                      onOpen={setOpen}
                      onEdit={(monitor) => edit({ service, monitor })}
                      onDelete={(m) =>
                        askToDelete({ path: `${base}/monitors/${encodeURIComponent(m.id)}`, name: m.name, monitors: 0 })
                      }
                      run={run}
                    />
                  ) : (
                    <p className="empty">
                      {tr("Without monitors, nobody checks this service.", "Sin monitores, nadie comprueba este servicio.")}
                    </p>
                  )}
                  {shown && <Results key={shown.id} base={base} monitor={shown} />}
                </Section>
              );
            })}
      {/* The incidents of a deleted service stay. */}
      {data && <Incidents appId={appId} base={base} />}
      {data && data.services.length > 0 && <Maintenance base={base} services={data.services} onChange={reload} />}
      {deleting && (
        <Dialog labelledBy={deleteTitle} onClose={() => !busy && setDeleting(null)}>
          <h2 id={deleteTitle}>{tr(`Delete “${deleting.name}”?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p>
            {deleting.monitors > 0
              ? tr(
                  "Its monitors and their results are deleted too. You can’t undo it.",
                  "También se borran sus monitores y sus resultados. No se puede deshacer.",
                )
              : tr("Its results are deleted too. You can’t undo it.", "También se borran sus resultados. No se puede deshacer.")}
          </p>
          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          <div className="set-acts">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove(deleting)}>
              {tr("Delete", "Borrar")}
            </button>
            <button type="button" className="quiet" data-autofocus disabled={busy} onClick={() => setDeleting(null)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};
