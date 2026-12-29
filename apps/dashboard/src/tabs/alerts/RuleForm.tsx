// Creates or edits an alert rule.
import { useId, useState } from "react";
import {
  type AlertAction,
  type AlertCondition,
  type AlertDestination,
  type AlertKind,
  type AlertMetric,
  type AlertRule,
  api,
  type Module,
} from "../../api.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Sentence, useFormFocus } from "../Settings.tsx";
import {
  ACTION_LABEL,
  blank,
  check,
  comparesWindows,
  CONDITION_LABEL,
  type Draft,
  draftOf,
  errorText,
  type Field,
  kindsFor,
  kindText,
  METRIC_LABEL,
  metricsFor,
  takesKind,
  TYPE_LABEL,
} from "./rules.ts";
import { Preview } from "./Preview.tsx";
import { ServiceFields } from "./ServiceFields.tsx";

/** Same limits as `ruleSchema` in apps/server/src/alerts.ts. */
export const MAX_DESTINATIONS = 5;

export const RuleForm = ({
  appId,
  modules,
  destinations,
  rule,
  onDone,
  onCancel,
}: {
  appId: string;
  modules: Module[];
  destinations: AlertDestination[];
  rule: AlertRule | null;
  onDone: (message: string) => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState<Draft>(() => (rule ? draftOf(rule) : blank(destinations, modules)));
  const metrics = metricsFor(modules, rule?.kind === "metric" ? rule.metric : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: Field } | null>(null);
  const form = useFormFocus();
  const id = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  /** Marks the control that has the problem, and points it at the message. */
  const bad = (field: Field) =>
    error?.field === field ? { "aria-invalid": true, "aria-describedby": `${id}-problem` } : undefined;
  const problem = (...fields: Field[]) =>
    error?.field && fields.includes(error.field) ? (
      <span className="field-error set-problem" id={`${id}-problem`}>
        <LevelIcon level="act" size={12} />
        {error.text}
      </span>
    ) : null;

  const submit = async () => {
    const checked = check(draft);
    if ("problem" in checked) {
      setError({ text: checked.problem, field: checked.field });
      form.current?.querySelector<HTMLElement>(`[data-field="${checked.field}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const path = `/api/apps/${encodeURIComponent(appId)}/alerts${rule ? `/${encodeURIComponent(rule.id)}` : ""}`;
      await api<AlertRule>(path, { method: rule ? "PUT" : "POST", body: checked.input });
      onDone(rule ? tr("Alert rule saved.", "Regla de alerta guardada.") : tr("Alert rule created.", "Regla de alerta creada."));
    } catch (err) {
      setError({ text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const relative = comparesWindows(draft.condition);
  const offered = destinations.filter((d) => takesKind(d, draft.kind));
  const windowInput = (
    <input
      className="set-number"
      type="number"
      min={1}
      max={168}
      step="any"
      data-field="window"
      aria-label={tr("Window (hours)", "Ventana (horas)")}
      value={draft.windowHours}
      {...bad("window")}
      onChange={(e) => update({ windowHours: e.target.value })}
    />
  );

  return (
    <form
      ref={form}
      className="set-form set-split"
      aria-labelledby={`${id}-title`}
      // The checks below explain a problem next to its field, in the language of the page.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <div className="set-fields">
        <h2 id={`${id}-title`}>
          {rule ? tr("Edit alert rule", "Editar regla de alerta") : tr("New alert rule", "Nueva regla de alerta")}
        </h2>
        <label className="field set-name">
          <span>{tr("Notify on", "Avisar de")}</span>
          <select
            value={draft.kind}
            aria-describedby={`${id}-kind`}
            onChange={(e) => {
              const kind = e.target.value as AlertKind;
              const refused = new Set(destinations.filter((d) => !takesKind(d, kind)).map((d) => d.id));
              update({ kind, destinations: draft.destinations.filter((d) => !refused.has(d)) });
            }}
          >
            {kindsFor(modules, rule?.kind).map((k) => (
              <option key={k} value={k}>
                {kindText(k, metrics).label}
              </option>
            ))}
          </select>
        </label>
        <p id={`${id}-kind`} className="sub set-under">
          {kindText(draft.kind, metrics).hint}
        </p>
        {draft.kind === "metric" ? (
          <div>
            <Sentence
              text={
                relative
                  ? tr(
                      "Notify when {metric} {condition} {limit} over {window} compared with the same hours a week earlier, if there were at least {minimum} then",
                      "Avisar cuando {metric} {condition} {limit} en {window} respecto a las mismas horas de la semana anterior, si entonces hubo al menos {minimum}",
                    )
                  : tr(
                      "Notify when {metric} {condition} {limit} over the last {window}",
                      "Avisar cuando {metric} {condition} {limit} en las últimas {window}",
                    )
              }
              parts={{
                metric: (
                  <>
                    <select
                      aria-label={tr("Metric", "Métrica")}
                      value={draft.metric}
                      onChange={(e) => update({ metric: e.target.value as AlertMetric })}
                    >
                      {metrics.map((m) => (
                        <option key={m} value={m}>
                          {METRIC_LABEL[m]}
                        </option>
                      ))}
                    </select>
                    {draft.metric === "events" && (
                      <>
                        {" "}
                        {tr("named", "con el nombre")}{" "}
                        <input
                          className="set-event"
                          aria-label={tr("Event name (optional)", "Nombre del evento (opcional)")}
                          placeholder={tr("any name", "cualquiera")}
                          value={draft.eventName}
                          maxLength={200}
                          autoCapitalize="off"
                          spellCheck={false}
                          onChange={(e) => update({ eventName: e.target.value })}
                        />
                      </>
                    )}
                  </>
                ),
                condition: (
                  <select
                    aria-label={tr("Condition", "Condición")}
                    value={draft.condition}
                    onChange={(e) => update({ condition: e.target.value as AlertCondition })}
                  >
                    {(Object.keys(CONDITION_LABEL) as AlertCondition[]).map((c) => (
                      <option key={c} value={c}>
                        {CONDITION_LABEL[c]}
                      </option>
                    ))}
                  </select>
                ),
                limit: (
                  <span className="set-unit">
                    {!relative && draft.metric === "revenue" && "$"}
                    <input
                      className="set-number"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      data-field="limit"
                      aria-label={relative ? tr("Change (%)", "Cambio (%)") : tr("Threshold", "Umbral")}
                      value={draft.limit}
                      {...bad("limit")}
                      onChange={(e) => update({ limit: e.target.value })}
                    />
                    {relative && "%"}
                  </span>
                ),
                window: (
                  <span className="set-unit">
                    {windowInput} {tr("hours", "horas")}
                  </span>
                ),
                minimum: (
                  <input
                    className="set-number"
                    type="number"
                    min={1}
                    step="any"
                    data-field="minimum"
                    aria-label={tr("Minimum baseline", "Base mínima")}
                    value={draft.minBaseline}
                    {...bad("minimum")}
                    onChange={(e) => update({ minBaseline: e.target.value })}
                  />
                ),
              }}
            />
            {problem("limit", "window", "minimum")}
            {relative && (
              <p className="sub">
                {tr(
                  "Small numbers make the percentage jump. The minimum keeps quiet hours from waking you up.",
                  "Con números pequeños el porcentaje da saltos. El mínimo evita avisos en horas tranquilas.",
                )}
              </p>
            )}
          </div>
        ) : draft.kind === "crash_free" ? (
          <div>
            <Sentence
              text={tr(
                "Notify when crash-free sessions fall below {limit} over the last {window} and there were at least {minimum}",
                "Avisar cuando las sesiones sin fallos bajen del {limit} en las últimas {window} y haya habido al menos {minimum}",
              )}
              parts={{
                limit: (
                  <span className="set-unit">
                    <input
                      className="set-number"
                      type="number"
                      inputMode="decimal"
                      min={50}
                      max={100}
                      step={0.1}
                      data-field="limit"
                      aria-label={tr("Threshold (%)", "Umbral (%)")}
                      value={draft.threshold}
                      {...bad("limit")}
                      onChange={(e) => update({ threshold: e.target.value })}
                    />
                    %
                  </span>
                ),
                window: (
                  <span className="set-unit">
                    {windowInput} {tr("hours", "horas")}
                  </span>
                ),
                minimum: (
                  <span className="set-unit">
                    <input
                      className="set-number"
                      type="number"
                      min={1}
                      step="any"
                      data-field="minimum"
                      aria-label={tr("Minimum sessions", "Sesiones mínimas")}
                      value={draft.minSessions}
                      {...bad("minimum")}
                      onChange={(e) => update({ minSessions: e.target.value })}
                    />{" "}
                    {tr("sessions", "sesiones")}
                  </span>
                ),
              }}
            />
            {problem("limit", "window", "minimum")}
            <p className="sub">
              {tr(
                "Few sessions make the percentage jump. The minimum keeps quiet nights from waking you up.",
                "Con pocas sesiones el porcentaje da saltos. El mínimo evita avisos en noches tranquilas.",
              )}
            </p>
          </div>
        ) : draft.kind === "release" ? (
          <Sentence
            text={tr("Notify when the recommendation is to {action}", "Avisar cuando la recomendación sea {action}")}
            parts={{
              action: (
                <select
                  aria-label={tr("Recommendation", "Recomendación")}
                  value={draft.minAction}
                  onChange={(e) => update({ minAction: e.target.value as AlertAction })}
                >
                  {(Object.keys(ACTION_LABEL) as AlertAction[]).map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABEL[a]}
                    </option>
                  ))}
                </select>
              ),
            }}
          />
        ) : draft.kind === "service" ? (
          <ServiceFields draft={draft} update={update} />
        ) : (
          <label className="choice">
            <input type="checkbox" checked={draft.fatalOnly} onChange={(e) => update({ fatalOnly: e.target.checked })} />
            <span>
              <strong>{tr("Crashes only", "Solo cierres")}</strong>
              <small>{tr("Ignore handled, non-fatal errors.", "Ignora los errores controlados que no cierran la app.")}</small>
            </span>
          </label>
        )}
        <fieldset className="choices" aria-describedby={error?.field === "destinations" ? `${id}-problem` : undefined}>
          <legend>{tr("Send to", "Enviar a")}</legend>
          {offered.map((d, i) => (
            <label key={d.id} className="choice">
              <input
                type="checkbox"
                data-field={i === 0 ? "destinations" : undefined}
                checked={draft.destinations.includes(d.id)}
                onChange={(e) =>
                  update({
                    destinations: e.target.checked
                      ? [...draft.destinations, d.id]
                      : draft.destinations.filter((id) => id !== d.id),
                  })
                }
              />
              <span>
                {d.name} <span className="muted">{TYPE_LABEL[d.type]}</span>
              </span>
            </label>
          ))}
          {problem("destinations")}
          {offered.length < destinations.length && (
            <p className="sub">
              {tr(
                "GitHub Issues and Jira only take new issues and regressions.",
                "GitHub Issues y Jira solo aceptan incidencias nuevas y regresiones.",
              )}
            </p>
          )}
        </fieldset>
        <label className="field set-name">
          <span>{tr("Name", "Nombre")}</span>
          <input
            value={draft.name}
            maxLength={80}
            required
            data-field="name"
            {...bad("name")}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        {problem("name") ?? <p className="sub set-under">{tr("Appears in the notification.", "Aparece en la notificación.")}</p>}
        <label className="choice">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
          <span>
            <strong>{tr("Enabled", "Activada")}</strong>
          </span>
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error.text}
          </div>
        )}
        <div className="set-acts">
          <button className="primary" aria-disabled={busy}>
            {busy ? tr("Saving…", "Guardando…") : rule ? tr("Save rule", "Guardar regla") : tr("Create rule", "Crear regla")}
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      </div>
      <Preview appId={appId} draft={draft} />
    </form>
  );
};
