import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  type AlertCondition,
  type AlertDelivery,
  type AlertDestination,
  type AlertKind,
  type AlertMetric,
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
import { Digests } from "./Digests.tsx";

/** Same limits as `ruleSchema` in apps/server/src/alerts.ts. */
const MAX_DESTINATIONS = 5;
const DEFAULT_MIN_BASELINE = 20;

export const KIND_LABEL: Record<AlertKind, string> = {
  new_issue: tr("New issue", "Nueva incidencia"),
  regression: tr("Regression", "Regresión"),
  crash_free: tr("Crash-free sessions", "Sesiones sin crashes"),
  metric: tr("Usage or revenue metric", "Métrica de uso o ingresos"),
};

const METRIC_LABEL: Record<AlertMetric, string> = {
  events: tr("Events", "Eventos"),
  sessions: tr("Sessions", "Sesiones"),
  active_users: tr("Active users", "Usuarios activos"),
  errors: tr("Errors", "Errores"),
  revenue: tr("Net revenue (USD)", "Ingresos netos (USD)"),
};

const CONDITION_LABEL: Record<AlertCondition, string> = {
  above: tr("Goes above", "Sube por encima de"),
  below: tr("Falls below", "Baja por debajo de"),
  drops: tr("Drops week over week", "Cae respecto a la semana anterior"),
  rises: tr("Rises week over week", "Sube respecto a la semana anterior"),
};

const comparesWindows = (c: AlertCondition) => c === "drops" || c === "rises";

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
  metric: tr(
    "When usage or revenue crosses a limit or changes against the same window 7 days earlier, and again when it is back to normal. Checked every 5 minutes.",
    "Cuando el uso o los ingresos cruzan un límite o cambian respecto a la misma ventana 7 días antes, y otra vez cuando vuelven a la normalidad. Se comprueba cada 5 minutos.",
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
  metric_recovered: tr("Recovered", "Recuperado"),
  test: tr("Test", "Prueba"),
  digest: tr("Digest", "Resumen"),
};

const DELIVERY_STATUS: Record<AlertDelivery["status"], string> = {
  pending: tr("Pending", "Pendiente"),
  sent: tr("Sent", "Enviada"),
  failed: tr("Failed", "Fallida"),
  suppressed: tr("Suppressed (hourly limit)", "Omitida (límite por hora)"),
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const metricCondition = (rule: Extract<AlertRuleInput, { kind: "metric" }>) => {
  const name = METRIC_LABEL[rule.metric];
  const what = rule.eventName ? `${name} "${rule.eventName}"` : name;
  const window = `${rule.windowHours} h`;
  if (rule.condition === "above")
    return tr(`${what} above ${rule.threshold} over ${window}`, `${what} por encima de ${rule.threshold} en ${window}`);
  if (rule.condition === "below")
    return tr(`${what} below ${rule.threshold} over ${window}`, `${what} por debajo de ${rule.threshold} en ${window}`);
  const least = rule.minBaseline ?? DEFAULT_MIN_BASELINE;
  return rule.condition === "drops"
    ? tr(
        `${what} down ${rule.threshold}% or more over ${window} against a week earlier (baseline at least ${least})`,
        `${what}: caída del ${rule.threshold}% o más en ${window} respecto a una semana antes (base mínima ${least})`,
      )
    : tr(
        `${what} up ${rule.threshold}% or more over ${window} against a week earlier (baseline at least ${least})`,
        `${what}: subida del ${rule.threshold}% o más en ${window} respecto a una semana antes (base mínima ${least})`,
      );
};

/** A short sentence describing when a rule fires. */
export const condition = (rule: AlertRuleInput) =>
  rule.kind === "metric"
    ? metricCondition(rule)
    : rule.kind === "crash_free"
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
  metric: AlertMetric;
  eventName: string;
  condition: AlertCondition;
  /** Separate from the crash-free threshold, whose default makes no sense for a metric. */
  limit: string;
  minBaseline: string;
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
  metric: "events",
  eventName: "",
  condition: "drops",
  limit: "50",
  minBaseline: String(DEFAULT_MIN_BASELINE),
});

const draftOf = (rule: AlertRule): Draft => {
  const draft: Draft = {
    ...blank([]),
    name: rule.name,
    kind: rule.kind,
    destinations: rule.destinations,
    enabled: rule.enabled,
  };
  if (rule.kind === "crash_free")
    return {
      ...draft,
      threshold: String(rule.threshold),
      windowHours: String(rule.windowHours),
      minSessions: String(rule.minSessions),
    };
  if (rule.kind === "metric")
    return {
      ...draft,
      metric: rule.metric,
      eventName: rule.eventName ?? "",
      condition: rule.condition,
      limit: String(rule.threshold),
      windowHours: String(rule.windowHours),
      minBaseline: String(rule.minBaseline ?? DEFAULT_MIN_BASELINE),
    };
  return { ...draft, fatalOnly: rule.fatalOnly };
};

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
  const windowHours = Number(d.windowHours);
  const windowProblem =
    !Number.isInteger(windowHours) || windowHours < 1 || windowHours > 168
      ? { problem: tr("Use a window of 1 to 168 hours.", "Usa una ventana de 1 a 168 horas.") }
      : null;
  if (d.kind === "metric") {
    const threshold = Number(d.limit);
    const minBaseline = Number(d.minBaseline);
    const relative = comparesWindows(d.condition);
    const most = d.condition === "drops" ? 100 : 100_000;
    if (relative && !(threshold > 0 && threshold <= most))
      return { problem: tr(`Use a percentage above 0, up to ${most}.`, `Usa un porcentaje mayor que 0, hasta ${most}.`) };
    if (!relative && (!d.limit.trim() || !Number.isFinite(threshold) || (threshold < 0 && d.metric !== "revenue")))
      return { problem: tr("Enter a threshold of 0 or more.", "Escribe un umbral de 0 o más.") };
    if (windowProblem) return windowProblem;
    if (relative && !(minBaseline >= 1))
      return { problem: tr("Use a minimum baseline of 1 or more.", "Usa una base mínima de 1 o más.") };
    const eventName = d.metric === "events" ? d.eventName.trim() : "";
    return {
      input: {
        ...base,
        kind: d.kind,
        metric: d.metric,
        ...(eventName ? { eventName } : {}),
        condition: d.condition,
        threshold,
        windowHours,
        ...(relative ? { minBaseline } : {}),
      },
    };
  }
  if (d.kind !== "crash_free") return { input: { ...base, kind: d.kind, fatalOnly: d.fatalOnly } };
  const threshold = Number(d.threshold);
  const minSessions = Number(d.minSessions);
  if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100)
    return { problem: tr("Use a threshold from 50 to 100%.", "Usa un umbral de 50 a 100 %.") };
  if (windowProblem) return windowProblem;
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
      {draft.kind === "metric" ? (
        <div className="grid retention-grid">
          <label className="field">
            <span>{tr("Metric", "Métrica")}</span>
            <select value={draft.metric} onChange={(e) => update({ metric: e.target.value as AlertMetric })}>
              {(Object.keys(METRIC_LABEL) as AlertMetric[]).map((m) => (
                <option key={m} value={m}>
                  {METRIC_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
          {draft.metric === "events" && (
            <label className="field">
              <span>{tr("Event name (optional)", "Nombre del evento (opcional)")}</span>
              <input value={draft.eventName} maxLength={200} onChange={(e) => update({ eventName: e.target.value })} />
            </label>
          )}
          <label className="field">
            <span>{tr("Condition", "Condición")}</span>
            <select value={draft.condition} onChange={(e) => update({ condition: e.target.value as AlertCondition })}>
              {(Object.keys(CONDITION_LABEL) as AlertCondition[]).map((c) => (
                <option key={c} value={c}>
                  {CONDITION_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{comparesWindows(draft.condition) ? tr("Change (%)", "Cambio (%)") : tr("Threshold", "Umbral")}</span>
            <input
              type="number"
              inputMode="decimal"
              step="any"
              value={draft.limit}
              onChange={(e) => update({ limit: e.target.value })}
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
          {comparesWindows(draft.condition) && (
            <label className="field">
              <span>{tr("Minimum baseline", "Base mínima")}</span>
              <input type="number" min={1} value={draft.minBaseline} onChange={(e) => update({ minBaseline: e.target.value })} />
            </label>
          )}
        </div>
      ) : draft.kind === "crash_free" ? (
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
                    <span className="badge">
                      {r.kind === "metric" ? tr("Triggered", "Disparada") : tr("Below threshold", "Bajo el umbral")}
                    </span>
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
                        <span className="row actions">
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

      <Digests
        appId={appId}
        destinations={state.destinations}
        digests={state.digests ?? []}
        canManage={canManage}
        busy={busy}
        run={run}
        onSaved={(message) => {
          setStatus(message);
          reload();
        }}
      />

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
