import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  type AlertDelivery,
  type AlertDestination,
  type AlertKind,
  type AlertRule,
  type AlertRuleInput,
  type AlertsState,
  api,
  type DestinationType,
} from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { useAccess } from "../session.tsx";

/** Same limits as `ruleSchema` in apps/server/src/alerts.ts. */
const MAX_DESTINATIONS = 5;

export const KIND_LABEL: Record<AlertKind, string> = {
  new_issue: tr("New issue", "Nueva incidencia"),
  regression: tr("Regression", "Regresión"),
  crash_free: tr("Crash-free sessions", "Sesiones sin crashes"),
};

const KIND_HINT: Record<AlertKind, string> = {
  new_issue: tr("When an error or crash with a new fingerprint arrives.", "Cuando llega un error o crash con una huella nueva."),
  regression: tr(
    "When a new occurrence arrives for an issue you marked as resolved.",
    "Cuando llega una nueva aparición de una incidencia que marcaste como resuelta.",
  ),
  crash_free: tr(
    "When the share of sessions without a crash falls below a threshold, and again when it recovers.",
    "Cuando el porcentaje de sesiones sin crash baja de un umbral, y otra vez cuando se recupera.",
  ),
};

const TYPE_LABEL: Record<DestinationType, string> = {
  webhook: "Webhook",
  slack: "Slack",
  discord: "Discord",
  email: "Email",
};

const DELIVERY_KIND: Record<AlertDelivery["kind"], string> = {
  ...KIND_LABEL,
  crash_free_recovered: tr("Recovered", "Recuperado"),
  test: tr("Test", "Prueba"),
};

const DELIVERY_STATUS: Record<AlertDelivery["status"], string> = {
  pending: tr("Pending", "Pendiente"),
  sent: tr("Sent", "Enviada"),
  failed: tr("Failed", "Fallida"),
  suppressed: tr("Suppressed (hourly limit)", "Omitida (límite por hora)"),
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A short sentence describing when a rule fires. */
export const condition = (rule: AlertRuleInput) =>
  rule.kind === "crash_free"
    ? tr(
        `Below ${rule.threshold}% over ${rule.windowHours} h (at least ${rule.minSessions} sessions)`,
        `Por debajo del ${rule.threshold}% en ${rule.windowHours} h (al menos ${rule.minSessions} sesiones)`,
      )
    : rule.fatalOnly
      ? tr("Crashes only", "Solo crashes")
      : tr("Errors and crashes", "Errores y crashes");

type Draft = {
  name: string;
  kind: AlertKind;
  destinations: string[];
  enabled: boolean;
  fatalOnly: boolean;
  threshold: string;
  windowHours: string;
  minSessions: string;
};

const blank = (destinations: AlertDestination[]): Draft => ({
  name: "",
  kind: "new_issue",
  destinations: destinations.length === 1 ? [destinations[0]?.id as string] : [],
  enabled: true,
  fatalOnly: false,
  threshold: "99",
  windowHours: "24",
  minSessions: "100",
});

const draftOf = (rule: AlertRule): Draft => ({
  name: rule.name,
  kind: rule.kind,
  destinations: rule.destinations,
  enabled: rule.enabled,
  fatalOnly: rule.kind === "crash_free" ? false : rule.fatalOnly,
  threshold: rule.kind === "crash_free" ? String(rule.threshold) : "99",
  windowHours: rule.kind === "crash_free" ? String(rule.windowHours) : "24",
  minSessions: rule.kind === "crash_free" ? String(rule.minSessions) : "100",
});

/** Why a draft cannot be saved, or the request body when it can. */
export const toInput = (d: Draft): { problem: string } | { input: AlertRuleInput } => {
  const name = d.name.trim();
  if (!name || name.length > 80)
    return { problem: tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres.") };
  if (d.destinations.length === 0) return { problem: tr("Choose at least one destination.", "Elige al menos un destino.") };
  if (d.destinations.length > MAX_DESTINATIONS)
    return {
      problem: tr(`Choose up to ${MAX_DESTINATIONS} destinations.`, `Elige como máximo ${MAX_DESTINATIONS} destinos.`),
    };
  const base = { name, destinations: d.destinations, enabled: d.enabled };
  if (d.kind !== "crash_free") return { input: { ...base, kind: d.kind, fatalOnly: d.fatalOnly } };
  const threshold = Number(d.threshold);
  const windowHours = Number(d.windowHours);
  const minSessions = Number(d.minSessions);
  if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100)
    return { problem: tr("Use a threshold from 50 to 100%.", "Usa un umbral de 50 a 100 %.") };
  if (!Number.isInteger(windowHours) || windowHours < 1 || windowHours > 168)
    return { problem: tr("Use a window of 1 to 168 hours.", "Usa una ventana de 1 a 168 horas.") };
  if (!Number.isInteger(minSessions) || minSessions < 1 || minSessions > 1_000_000)
    return { problem: tr("Use a whole number of sessions.", "Usa un número entero de sesiones.") };
  return { input: { ...base, kind: "crash_free", threshold, windowHours, minSessions } };
};

const RuleForm = ({
  appId,
  destinations,
  rule,
  onDone,
  onCancel,
}: {
  appId: string;
  destinations: AlertDestination[];
  rule: AlertRule | null;
  onDone: (message: string) => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState<Draft>(() => (rule ? draftOf(rule) : blank(destinations)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const kindHint = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };

  const submit = async () => {
    const checked = toInput(draft);
    if ("problem" in checked) return setError(checked.problem);
    setBusy(true);
    try {
      const path = `/api/apps/${encodeURIComponent(appId)}/alerts${rule ? `/${encodeURIComponent(rule.id)}` : ""}`;
      await api<AlertRule>(path, { method: rule ? "PUT" : "POST", body: checked.input });
      onDone(rule ? tr("Alert rule saved.", "Regla de alerta guardada.") : tr("Alert rule created.", "Regla de alerta creada."));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="card stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <h2 id={titleId}>
        {rule ? tr("Edit alert rule", "Editar regla de alerta") : tr("New alert rule", "Nueva regla de alerta")}
      </h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input value={draft.name} maxLength={80} required onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label className="field">
        <span>{tr("Notify on", "Avisar de")}</span>
        <select value={draft.kind} aria-describedby={kindHint} onChange={(e) => update({ kind: e.target.value as AlertKind })}>
          {(Object.keys(KIND_LABEL) as AlertKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <small id={kindHint} className="muted">
          {KIND_HINT[draft.kind]}
        </small>
      </label>
      {draft.kind === "crash_free" ? (
        <div className="grid retention-grid">
          <label className="field">
            <span>{tr("Threshold (%)", "Umbral (%)")}</span>
            <input
              type="number"
              inputMode="decimal"
              min={50}
              max={100}
              step={0.1}
              value={draft.threshold}
              onChange={(e) => update({ threshold: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{tr("Window (hours)", "Ventana (horas)")}</span>
            <input
              type="number"
              min={1}
              max={168}
              value={draft.windowHours}
              onChange={(e) => update({ windowHours: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{tr("Minimum sessions", "Sesiones mínimas")}</span>
            <input type="number" min={1} value={draft.minSessions} onChange={(e) => update({ minSessions: e.target.value })} />
          </label>
        </div>
      ) : (
        <label className="choice">
          <input type="checkbox" checked={draft.fatalOnly} onChange={(e) => update({ fatalOnly: e.target.checked })} />
          <span>
            <strong>{tr("Crashes only", "Solo crashes")}</strong>
            <small>{tr("Ignore handled, non-fatal errors.", "Ignora los errores controlados que no cierran la app.")}</small>
          </span>
        </label>
      )}
      <fieldset className="choices">
        <legend>{tr("Destinations", "Destinos")}</legend>
        {destinations.map((d) => (
          <label key={d.id} className="choice">
            <input
              type="checkbox"
              checked={draft.destinations.includes(d.id)}
              onChange={(e) =>
                update({
                  destinations: e.target.checked ? [...draft.destinations, d.id] : draft.destinations.filter((id) => id !== d.id),
                })
              }
            />
            <span>
              {d.name} <span className="badge">{TYPE_LABEL[d.type]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="choice">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
        <span>
          <strong>{tr("Enabled", "Activada")}</strong>
        </span>
      </label>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" aria-disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : rule ? tr("Save rule", "Guardar regla") : tr("Create rule", "Crear regla")}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

const AlertsView = ({ appId, state, reload }: { appId: string; state: AlertsState; reload: () => void }) => {
  const canManage = useAccess().can("manage");
  const [editing, setEditing] = useState<AlertRule | "new" | null>(null);
  const [deleting, setDeleting] = useState<AlertRule | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const destinationsTitle = useId();
  const rulesTitle = useId();
  const historyTitle = useId();
  const deleteTitle = useId();
  const names = new Map(state.destinations.map((d) => [d.id, d.name]));
  const base = `/api/apps/${encodeURIComponent(appId)}/alerts`;

  /** Runs an API call and reports the outcome. Resolves to whether it worked. */
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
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

  return (
    <div className="stack">
      {!canManage && (
        <p className="notice" style={{ margin: 0 }}>
          {tr(
            "Only people who can manage apps can change alert rules.",
            "Solo quien puede gestionar apps puede cambiar las reglas de alerta.",
          )}
        </p>
      )}

      <section className="card stack" aria-labelledby={destinationsTitle}>
        <h2 id={destinationsTitle}>{tr("Destinations", "Destinos")}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Whoever runs this server sets the destinations in PULSO_ALERT_DESTINATIONS. Their addresses and secrets stay on the server.",
            "Quien administra este servidor define los destinos en PULSO_ALERT_DESTINATIONS. Sus direcciones y secretos se quedan en el servidor.",
          )}
        </p>
        {state.destinations.length === 0 ? (
          <div className="empty">
            {tr(
              "No destinations are configured yet. See docs/alerts.md to add a webhook, Slack, Discord or email destination.",
              "Todavía no hay destinos configurados. Consulta docs/alerts.es.md para añadir un webhook, Slack, Discord o email.",
            )}
          </div>
        ) : (
          <ul className="stack" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
            {state.destinations.map((d) => (
              <li key={d.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {d.name} <span className="badge">{TYPE_LABEL[d.type]}</span>
                </span>
                {canManage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => api(`${base}/test`, { method: "POST", body: { destination: d.id } }),
                        tr(`Test notification queued for ${d.name}.`, `Notificación de prueba en cola para ${d.name}.`),
                      )
                    }
                  >
                    {tr(`Send test to ${d.name}`, `Enviar prueba a ${d.name}`)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby={rulesTitle}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id={rulesTitle}>{tr("Alert rules", "Reglas de alerta")}</h2>
          {canManage && state.destinations.length > 0 && editing === null && (
            <button type="button" className="primary" onClick={() => setEditing("new")}>
              {tr("New rule", "Nueva regla")}
            </button>
          )}
        </div>
        {state.rules.length === 0 ? (
          <div className="empty">{tr("No alert rules yet.", "Todavía no hay reglas de alerta.")}</div>
        ) : (
          <DataTable
            rows={state.rules}
            columns={[
              { key: "name", label: tr("Name", "Nombre"), render: (r) => r.name },
              { key: "kind", label: tr("Notify on", "Avisar de"), render: (r) => KIND_LABEL[r.kind] },
              { key: "condition", label: tr("Condition", "Condición"), render: (r) => condition(r) },
              {
                key: "destinations",
                label: tr("Destinations", "Destinos"),
                render: (r) => r.destinations.map((id) => names.get(id) ?? id).join(", "),
              },
              {
                key: "state",
                label: tr("Status", "Estado"),
                render: (r) =>
                  !r.enabled ? (
                    <span className="badge">{tr("Paused", "En pausa")}</span>
                  ) : r.state === "firing" ? (
                    <span className="badge">{tr("Below threshold", "Bajo el umbral")}</span>
                  ) : (
                    <span className="badge">{tr("Active", "Activa")}</span>
                  ),
              },
              ...(canManage
                ? [
                    {
                      key: "actions",
                      label: tr("Actions", "Acciones"),
                      render: (r: AlertRule) => (
                        <span className="row">
                          <button
                            type="button"
                            aria-label={tr(`Edit ${r.name}`, `Editar ${r.name}`)}
                            onClick={() => setEditing(r)}
                          >
                            {tr("Edit", "Editar")}
                          </button>
                          <button
                            type="button"
                            className="danger"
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
            ]}
          />
        )}
      </section>

      {editing !== null && (
        <RuleForm
          key={editing === "new" ? "new" : editing.id}
          appId={appId}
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

      <section className="card stack" aria-labelledby={historyTitle}>
        <h2 id={historyTitle}>{tr("Recent notifications", "Notificaciones recientes")}</h2>
        {state.deliveries.length === 0 ? (
          <div className="empty">{tr("No notifications yet.", "Todavía no hay notificaciones.")}</div>
        ) : (
          <DataTable
            rows={state.deliveries}
            columns={[
              { key: "at", label: tr("Created", "Creada"), render: (d) => date(d.createdAt) },
              { key: "kind", label: tr("Type", "Tipo"), render: (d) => DELIVERY_KIND[d.kind] },
              {
                key: "destination",
                label: tr("Destination", "Destino"),
                render: (d) => names.get(d.destination) ?? d.destination,
              },
              { key: "summary", label: tr("Summary", "Resumen"), render: (d) => d.summary ?? "—" },
              {
                key: "status",
                label: tr("Status", "Estado"),
                render: (d) => (
                  <>
                    <span className="badge">{DELIVERY_STATUS[d.status]}</span>
                    {d.lastError && <small className="muted"> {d.lastError}</small>}
                  </>
                ),
              },
              { key: "attempts", label: tr("Attempts", "Intentos"), num: true, render: (d) => d.attempts },
            ]}
          />
        )}
      </section>

      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <p role="status" className="small" style={{ margin: 0 }}>
        {status}
      </p>

      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${deleting.name}"?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
            {tr(
              "The rule stops sending notifications and its pending notifications are dropped.",
              "La regla deja de enviar notificaciones y se descartan las que tenía pendientes.",
            )}
          </p>
          <div className="row">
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
  const { data, error, reload } = useApi<AlertsState>(`/api/apps/${encodeURIComponent(app.id)}/alerts`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
      </div>
    );
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return <AlertsView appId={app.id} state={data} reload={reload} />;
};
