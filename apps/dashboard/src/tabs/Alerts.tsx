import "../styles/setup.css";
import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { type AlertDelivery, type AlertDestination, type AlertRule, type AlertsState, api, type Module } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { isoDay } from "../csv.ts";
import { Dialog } from "../Dialog.tsx";
import { date, int, shortDay } from "../format.ts";
import { useApi } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { modulesOf } from "../modules.ts";
import { JumpLinks, Loading, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { Digests } from "./Digests.tsx";
import { Outcome } from "./Settings.tsx";
import { condition, errorText, isTracker, KIND_LABEL, TYPE_LABEL } from "./alerts/rules.ts";
import { RuleForm } from "./alerts/RuleForm.tsx";

export { condition, toInput } from "./alerts/rules.ts";
export { previewable, estimate } from "./alerts/Preview.tsx";

const DELIVERY_KIND: Record<AlertDelivery["kind"], string> = {
  ...KIND_LABEL,
  crash_free_recovered: tr("Recovered", "Recuperado"),
  metric_recovered: tr("Recovered", "Recuperado"),
  service_down: tr("Service down", "Servicio caído"),
  service_reminder: tr("Service still down", "El servicio sigue caído"),
  service_recovered: tr("Service recovered", "Servicio recuperado"),
  service_ended: tr("Service not watched any more", "El servicio ya no se vigila"),
  certificate: tr("TLS certificate", "Certificado TLS"),
  test: tr("Test", "Prueba"),
  digest: tr("Digest", "Resumen"),
};

const DELIVERY_STATUS: Record<AlertDelivery["status"], string> = {
  pending: tr("Pending", "Pendiente"),
  sent: tr("Delivered", "Entregada"),
  failed: tr("Failed", "Fallida"),
  suppressed: tr("Suppressed (hourly limit)", "Omitida (límite por hora)"),
};

/** "Delivered", or in red "Failed: HTTP 404". A pending one that already failed says why it is still waiting. */
const DeliveryStatus = ({ delivery: { status, lastError } }: { delivery: AlertDelivery }) => {
  // Something newer said it all, such as a recovery when the fall never arrived.
  if (status === "suppressed" && lastError) return tr("Not sent: it was no longer true", "Sin enviar: ya no era cierto");
  const text = lastError ? `${DELIVERY_STATUS[status]}: ${lastError}` : DELIVERY_STATUS[status];
  return status === "failed" ? (
    <span className="status act">
      <LevelIcon level="act" size={12} />
      <span>{text}</span>
    </span>
  ) : (
    text
  );
};

const AlertsView = ({
  appId,
  modules,
  state,
  reload,
}: {
  appId: string;
  modules: Module[];
  state: AlertsState;
  reload: () => void;
}) => {
  const canManage = useAccess().can("manage");
  const [editing, setEditing] = useState<AlertRule | "new" | null>(null);
  const [deleting, setDeletingRule] = useState<AlertRule | null>(null);
  const [deletingDigest, setDeletingDigest] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deleteTitle = useId();
  const names = new Map(state.destinations.map((d) => [d.id, d.name]));
  const base = `/api/apps/${encodeURIComponent(appId)}/alerts`;

  // An old error does not belong in a dialog that opens, nor on the page once it closes.
  const setDeleting = (rule: AlertRule | null) => {
    setError(null);
    setDeletingRule(rule);
  };

  /** Runs an API call and reports the outcome. Resolves to whether it worked. */
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      await action();
      setStatus(done);
      reload();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const ruleColumns: Column<AlertRule>[] = [
    {
      key: "name",
      label: tr("Rule", "Regla"),
      render: (r) => (
        <>
          <strong>{r.name}</strong>
          <div className="sub">
            {/* A metric rule already names its metric. */}
            {r.kind !== "metric" && `${KIND_LABEL[r.kind]}: `}
            <span>{condition(r)}</span>
          </div>
        </>
      ),
    },
    {
      key: "destinations",
      label: tr("Sends to", "Avisa a"),
      render: (r) => r.destinations.map((id) => names.get(id) ?? id).join(", "),
    },
    {
      key: "state",
      label: tr("Now", "Ahora"),
      render: (r) =>
        !r.enabled ? (
          tr("Paused", "En pausa")
        ) : r.state === "firing" ? (
          <Level level="act">
            {r.kind === "crash_free" ? tr("Below threshold", "Bajo el umbral") : tr("Triggered", "Disparada")}
          </Level>
        ) : (
          tr("Active", "Activa")
        ),
    },
    {
      key: "fired",
      label: tr("Last fired", "Último aviso"),
      num: true,
      render: (r) => (r.lastFiredAt ? shortDay(isoDay(r.lastFiredAt)) : tr("Never", "Nunca")),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            label: "",
            render: (r: AlertRule) => (
              <span className="set-row-acts">
                <button
                  type="button"
                  className="quiet"
                  aria-label={tr(`Edit ${r.name}`, `Editar ${r.name}`)}
                  onClick={() => setEditing(r)}
                >
                  {tr("Edit", "Editar")}
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={tr(`Delete ${r.name}`, `Borrar ${r.name}`)}
                  onClick={() => setDeleting(r)}
                >
                  {tr("Delete", "Borrar")}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  const destinations = (
    <Section
      id="destinations"
      title={tr("Destinations", "Destinos")}
      note={tr("Set by whoever runs this server", "Los define quien administra este servidor")}
    >
      {state.destinations.length === 0 ? (
        <div className="set-empty">
          <p>
            {tr(
              "No destinations are configured yet. See docs/alert-destinations.md to add Slack, Telegram, email or another one.",
              "Todavía no hay destinos configurados. Consulta docs/alert-destinations.es.md para añadir Slack, Telegram, email u otro.",
            )}
          </p>
        </div>
      ) : (
        <DataTable
          rows={state.destinations}
          columns={[
            { key: "name", label: tr("Name", "Nombre"), render: (d) => <strong>{d.name}</strong> },
            { key: "type", label: tr("Type", "Tipo"), render: (d) => TYPE_LABEL[d.type] },
            ...(canManage
              ? [
                  {
                    key: "actions",
                    label: "",
                    render: (d: AlertDestination) => (
                      <span className="set-row-acts">
                        <button
                          type="button"
                          className="quiet"
                          disabled={busy}
                          aria-label={
                            isTracker(d)
                              ? tr(`Open test ticket in ${d.name}`, `Abrir ticket de prueba en ${d.name}`)
                              : tr(`Send test to ${d.name}`, `Enviar prueba a ${d.name}`)
                          }
                          onClick={() =>
                            void run(
                              () => api(`${base}/test`, { method: "POST", body: { destination: d.id } }),
                              tr(`Test notification queued for ${d.name}.`, `Notificación de prueba en cola para ${d.name}.`),
                            )
                          }
                        >
                          {isTracker(d) ? tr("Open test ticket", "Abrir ticket de prueba") : tr("Send test", "Enviar prueba")}
                        </button>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      <p className="sub set-after">
        {tr(
          "They live in PULSO_ALERT_DESTINATIONS. Their addresses and secrets stay on the server.",
          "Están en PULSO_ALERT_DESTINATIONS. Sus direcciones y secretos se quedan en el servidor.",
        )}
      </p>
    </Section>
  );
  // Without a destination nothing else on the page works, so it comes first.
  const first = state.destinations.length === 0;

  return (
    <div className="stack">
      <JumpLinks
        items={[
          { id: "rules", label: tr("Rules", "Reglas") },
          { id: "digests", label: tr("Digests", "Resúmenes") },
          { id: "notifications", label: tr("Recent notifications", "Notificaciones recientes") },
          { id: "destinations", label: tr("Destinations", "Destinos") },
        ]}
      />
      {!canManage && (
        <p className="notice">
          {tr(
            "Only people who can manage apps can change alert rules.",
            "Solo quien puede gestionar apps puede cambiar las reglas de alerta.",
          )}
        </p>
      )}
      {first && destinations}

      {editing !== null && (
        <RuleForm
          key={editing === "new" ? "new" : editing.id}
          appId={appId}
          modules={modules}
          destinations={state.destinations}
          rule={editing === "new" ? null : editing}
          onCancel={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null);
            setStatus(message);
            reload();
          }}
        />
      )}

      <Section
        id="rules"
        title={tr("Rules", "Reglas")}
        tools={
          canManage &&
          !first && (
            // Kept in place while the form is open, so focus can come back to it.
            <button type="button" className="primary" hidden={editing !== null} onClick={() => setEditing("new")}>
              {tr("New rule", "Nueva regla")}
            </button>
          )
        }
      >
        {state.rules.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No alert rules yet", "Todavía no hay reglas de alerta")}</h3>
            <p>
              {tr(
                "A rule tells you when something breaks or a number moves, so you do not have to look here to find out.",
                "Una regla te avisa cuando algo falla o cambia una cifra, sin que tengas que venir a mirarlo.",
              )}
            </p>
          </div>
        ) : (
          <DataTable rows={state.rules} columns={ruleColumns} />
        )}
      </Section>

      <Digests
        appId={appId}
        destinations={state.destinations.filter((d) => !isTracker(d))}
        digests={state.digests ?? []}
        canManage={canManage}
        busy={busy}
        run={run}
        error={error}
        onDeleting={(open) => {
          setError(null);
          setDeletingDigest(open);
        }}
        onSaved={(message) => {
          setStatus(message);
          reload();
        }}
      />

      <Section id="notifications" title={tr("Recent notifications", "Notificaciones recientes")}>
        {state.deliveries.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No notifications yet", "Todavía no hay notificaciones")}</h3>
            <p>
              {tr(
                "Alerts, digests and tests appear here with their result.",
                "Aquí aparecen las alertas, los resúmenes y las pruebas, con su resultado.",
              )}
            </p>
          </div>
        ) : (
          <DataTable
            rows={state.deliveries}
            limit={10}
            columns={[
              { key: "at", label: tr("Created", "Creada"), render: (d) => date(d.createdAt) },
              { key: "kind", label: tr("Type", "Tipo"), render: (d) => DELIVERY_KIND[d.kind] },
              {
                key: "destination",
                label: tr("Destination", "Destino"),
                render: (d) => names.get(d.destination) ?? d.destination,
              },
              { key: "summary", label: tr("Summary", "Resumen"), render: (d) => d.summary ?? "—" },
              { key: "attempts", label: tr("Attempts", "Intentos"), num: true, render: (d) => int(d.attempts) },
              { key: "status", label: tr("Status", "Estado"), render: (d) => <DeliveryStatus delivery={d} /> },
            ]}
          />
        )}
      </Section>

      {!first && destinations}
      <Outcome status={status} error={deleting || deletingDigest ? null : error} />

      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${deleting.name}"?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p>
            {tr(
              "The rule stops sending notifications and its pending notifications are dropped.",
              "La regla deja de enviar notificaciones y se descartan las que tenía pendientes.",
            )}
          </p>
          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          <div className="set-acts">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api(`${base}/${encodeURIComponent(deleting.id)}`, { method: "DELETE" }),
                  tr("Alert rule deleted.", "Regla de alerta borrada."),
                ).then((ok) => ok && setDeleting(null))
              }
            >
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete rule", "Borrar regla")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(null)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

export const AlertsTab = ({ app }: TabProps) => {
  const { data, error, reload } = useApi<AlertsState>(`/api/apps/${encodeURIComponent(app.id)}/alerts?locale=${locale}`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data)
    return (
      <Section title={tr("Rules", "Reglas")}>
        <Loading height={56} />
      </Section>
    );
  return <AlertsView appId={app.id} modules={modulesOf(app)} state={data} reload={reload} />;
};
