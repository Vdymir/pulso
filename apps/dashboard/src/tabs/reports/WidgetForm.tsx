// Adds or edits one block of a report.
import { useEffect, useId, useRef, useState } from "react";
import type { ReportMetric, ReportWidget } from "../../api.ts";
import { tr } from "../../locale.ts";
import { MAX_LIST, METRIC_LABEL, newId, TYPE_LABEL } from "./model.ts";

type WidgetDraft = {
  type: ReportWidget["type"];
  title: string;
  metric: ReportMetric;
  event: string;
  kind: "track" | "screen";
  dimension: "platform" | "app_version";
  breakdownMetric: "sessions" | "active_users" | "crash_free_sessions";
  limit: string;
  fatalOnly: boolean;
};

const widgetDraft = (w: ReportWidget | null): WidgetDraft => ({
  type: w?.type ?? "kpi",
  title: w?.title ?? "",
  metric: w && (w.type === "kpi" || w.type === "trend") ? w.metric : "active_users",
  event: w && (w.type === "kpi" || w.type === "trend") ? (w.event ?? "") : "",
  kind: w?.type === "top_events" ? w.kind : "track",
  dimension: w?.type === "breakdown" ? w.dimension : "platform",
  breakdownMetric: w?.type === "breakdown" ? w.metric : "sessions",
  limit: w && "limit" in w ? String(w.limit) : "10",
  fatalOnly: w?.type === "top_issues" ? w.fatalOnly : false,
});

/** Why a widget draft is not valid, or the widget it describes. */
export const toWidget = (d: WidgetDraft, id: string): { problem: string } | { widget: ReportWidget } => {
  const title = d.title.trim();
  if (title.length > 120)
    return { problem: tr("Keep the title under 120 characters.", "El título debe tener menos de 120 caracteres.") };
  const base = { id, ...(title ? { title } : {}) };
  const limit = Number(d.limit);
  const listed = d.type === "top_events" || d.type === "breakdown" || d.type === "top_issues";
  if (listed && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST))
    return { problem: tr(`Show from 1 to ${MAX_LIST} rows.`, `Muestra de 1 a ${MAX_LIST} filas.`) };
  switch (d.type) {
    case "kpi":
    case "trend": {
      const event = d.metric === "events" ? d.event.trim() : "";
      if (event.length > 120)
        return {
          problem: tr("Event names have at most 120 characters.", "Los nombres de evento tienen como máximo 120 caracteres."),
        };
      return { widget: { ...base, type: d.type, metric: d.metric, ...(event ? { event } : {}) } };
    }
    case "top_events":
      return { widget: { ...base, type: "top_events", kind: d.kind, limit } };
    case "breakdown":
      return { widget: { ...base, type: "breakdown", dimension: d.dimension, metric: d.breakdownMetric, limit } };
    case "top_issues":
      return { widget: { ...base, type: "top_issues", fatalOnly: d.fatalOnly, limit } };
  }
};

export const WidgetForm = ({
  widget,
  events,
  onSave,
  onCancel,
}: {
  widget: ReportWidget | null;
  events: string[];
  onSave: (w: ReportWidget) => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState(() => widgetDraft(widget));
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const eventList = useId();
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);
  const update = (next: Partial<WidgetDraft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  const listed = draft.type === "top_events" || draft.type === "breakdown" || draft.type === "top_issues";

  return (
    <form
      className="card stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        const checked = toWidget(draft, widget?.id ?? newId());
        if ("problem" in checked) setError(checked.problem);
        else onSave(checked.widget);
      }}
    >
      <h2 id={titleId}>{widget ? tr("Edit widget", "Editar widget") : tr("Add a widget", "Añadir un widget")}</h2>
      <div className="explore-fields">
        <label className="field">
          <span>{tr("Widget", "Widget")}</span>
          <select ref={first} value={draft.type} onChange={(e) => update({ type: e.target.value as ReportWidget["type"] })}>
            {(Object.keys(TYPE_LABEL) as ReportWidget["type"][]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{tr("Title (optional)", "Título (opcional)")}</span>
          <input value={draft.title} maxLength={120} onChange={(e) => update({ title: e.target.value })} />
        </label>
        {(draft.type === "kpi" || draft.type === "trend") && (
          <label className="field">
            <span>{tr("Metric", "Métrica")}</span>
            <select value={draft.metric} onChange={(e) => update({ metric: e.target.value as ReportMetric })}>
              {(Object.keys(METRIC_LABEL) as ReportMetric[]).map((m) => (
                <option key={m} value={m}>
                  {METRIC_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
        )}
        {(draft.type === "kpi" || draft.type === "trend") && draft.metric === "events" && (
          <label className="field">
            <span>{tr("Only this event (optional)", "Solo este evento (opcional)")}</span>
            <input list={eventList} value={draft.event} maxLength={120} onChange={(e) => update({ event: e.target.value })} />
            <datalist id={eventList}>
              {events.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
        )}
        {draft.type === "top_events" && (
          <label className="field">
            <span>{tr("Kind", "Tipo")}</span>
            <select value={draft.kind} onChange={(e) => update({ kind: e.target.value as "track" | "screen" })}>
              <option value="track">{tr("Events", "Eventos")}</option>
              <option value="screen">{tr("Screens", "Pantallas")}</option>
            </select>
          </label>
        )}
        {draft.type === "breakdown" && (
          <>
            <label className="field">
              <span>{tr("Metric", "Métrica")}</span>
              <select
                value={draft.breakdownMetric}
                onChange={(e) => update({ breakdownMetric: e.target.value as WidgetDraft["breakdownMetric"] })}
              >
                {(["sessions", "active_users", "crash_free_sessions"] as const).map((m) => (
                  <option key={m} value={m}>
                    {METRIC_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{tr("By", "Por")}</span>
              <select value={draft.dimension} onChange={(e) => update({ dimension: e.target.value as WidgetDraft["dimension"] })}>
                <option value="platform">{tr("Platform", "Plataforma")}</option>
                <option value="app_version">{tr("App version", "Versión de la app")}</option>
              </select>
            </label>
          </>
        )}
        {listed && (
          <label className="field">
            <span>{tr("Rows", "Filas")}</span>
            <input type="number" min={1} max={MAX_LIST} value={draft.limit} onChange={(e) => update({ limit: e.target.value })} />
          </label>
        )}
      </div>
      {draft.type === "top_issues" && (
        <label className="choice">
          <input type="checkbox" checked={draft.fatalOnly} onChange={(e) => update({ fatalOnly: e.target.checked })} />
          <span>
            <strong>{tr("Crashes only", "Solo cierres")}</strong>
          </span>
        </label>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary">
          {widget ? tr("Update widget", "Actualizar widget") : tr("Add widget", "Añadir widget")}
        </button>
        <button type="button" onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
