import { useEffect, useId, useRef, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  api,
  ApiError,
  type Report,
  type ReportDefinition,
  type ReportInput,
  type ReportMetric,
  type ReportRange,
  type ReportRun,
  type ReportSuggestions,
  type ReportWidget,
  type WidgetResult,
} from "../api.ts";
import { BarList, type Column, DataTable, LineChart, slot } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, isoDay } from "../csv.ts";
import { Dialog } from "../Dialog.tsx";
import { date, int, pct } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import { useAccess } from "../session.tsx";

/** Same limits as apps/server/src/reports.ts. */
export const MAX_WIDGETS = 12;
const MAX_LIST = 20;
const MAX_PLATFORMS = 10;
const MAX_VERSIONS = 20;
const RANGE_DAYS = [7, 14, 30, 90, 180, 365];

export const METRIC_LABEL: Record<ReportMetric, string> = {
  active_users: tr("Active users", "Usuarios activos"),
  sessions: tr("Sessions", "Sesiones"),
  crash_free_sessions: tr("Crash-free sessions", "Sesiones sin crashes"),
  events: tr("Events", "Eventos"),
  errors: tr("Errors", "Errores"),
  crashes: tr("Crashes", "Crashes"),
};

const TYPE_LABEL: Record<ReportWidget["type"], string> = {
  kpi: tr("Number", "Cifra"),
  trend: tr("Daily trend", "Tendencia diaria"),
  top_events: tr("Top events", "Eventos principales"),
  breakdown: tr("Breakdown", "Desglose"),
  top_issues: tr("Top issues", "Incidencias principales"),
};

const DIMENSION_LABEL = { platform: tr("platform", "plataforma"), app_version: tr("app version", "versión de la app") };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isRate = (metric: string) => metric === "crash_free_sessions";
const formatMetric = (metric: string, v: number | null) => (isRate(metric) ? pct(v) : int(v));

/** The title a widget shows when it has none of its own. */
export const widgetTitle = (w: ReportWidget) => {
  if (w.title) return w.title;
  switch (w.type) {
    case "kpi":
      return w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric];
    case "trend":
      return tr(
        `${w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric]} per day`,
        `${w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric]} por día`,
      );
    case "top_events":
      return w.kind === "screen" ? tr("Top screens", "Pantallas principales") : TYPE_LABEL.top_events;
    case "breakdown":
      return tr(
        `${METRIC_LABEL[w.metric]} by ${DIMENSION_LABEL[w.dimension]}`,
        `${METRIC_LABEL[w.metric]} por ${DIMENSION_LABEL[w.dimension]}`,
      );
    case "top_issues":
      return w.fatalOnly ? tr("Top crashes", "Crashes principales") : TYPE_LABEL.top_issues;
  }
};

/** How a KPI compares with the period before it: a relative change for counts, points for rates. */
export const change = (metric: ReportMetric, value: number | null, previous: number | null) => {
  if (value === null || previous === null) return null;
  if (isRate(metric)) {
    const points = (value - previous) * 100;
    return tr(
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} pts vs previous period`,
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} pts frente al periodo anterior`,
    );
  }
  if (previous === 0) return value === 0 ? tr("No change", "Sin cambios") : tr("New this period", "Nuevo en este periodo");
  const ratio = (value - previous) / previous;
  return tr(
    `${ratio >= 0 ? "+" : "−"}${decimal(Math.abs(ratio) * 100, 1)}% vs previous period`,
    `${ratio >= 0 ? "+" : "−"}${decimal(Math.abs(ratio) * 100, 1)} % frente al periodo anterior`,
  );
};

/** Moves the widget at `index` by `delta` places. Out-of-range moves return the list unchanged. */
export const move = <T,>(list: readonly T[], index: number, delta: number): T[] => {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
};

export const rangeLabel = (r: ReportRange) =>
  r.type === "relative" ? tr(`Last ${r.days} days`, `Últimos ${r.days} días`) : `${r.from} → ${r.to}`;

const newId = () => `w${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

export const blankReport = (): ReportInput => ({
  name: "",
  description: "",
  visibility: "private",
  definition: {
    range: { type: "relative", days: 30 },
    filters: { platforms: [], appVersions: [] },
    widgets: [
      { id: "users", type: "kpi", metric: "active_users" },
      { id: "sessions", type: "kpi", metric: "sessions" },
      { id: "crash-free", type: "kpi", metric: "crash_free_sessions" },
      { id: "trend", type: "trend", metric: "sessions" },
    ],
  },
});

const inputOf = (r: Report): ReportInput => ({
  name: r.name,
  description: r.description,
  visibility: r.visibility,
  definition: r.definition,
});

/** Why a report cannot be saved, or null when it can. */
export const reportProblem = (d: ReportInput): string | null => {
  const name = d.name.trim();
  if (!name || name.length > 80) return tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres.");
  if (d.description.length > 500)
    return tr("Keep the description under 500 characters.", "La descripción debe tener menos de 500 caracteres.");
  if (d.definition.widgets.length > MAX_WIDGETS)
    return tr(`Use at most ${MAX_WIDGETS} widgets.`, `Usa como máximo ${MAX_WIDGETS} widgets.`);
  const r = d.definition.range;
  if (r.type === "absolute") {
    if (!r.from || !r.to || r.from > r.to)
      return tr("Choose a start date before the end date.", "Elige una fecha de inicio anterior a la de fin.");
    if ((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 >= 366)
      return tr("Use a range of at most 366 days.", "Usa un rango de 366 días como máximo.");
  }
  return null;
};

// ───────── Widget form ─────────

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

const WidgetForm = ({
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
      <div className="grid cols-2">
        <label className="field">
          <span>{tr("Widget", "Widget")}</span>
          <select value={draft.type} onChange={(e) => update({ type: e.target.value as ReportWidget["type"] })}>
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
            <strong>{tr("Crashes only", "Solo crashes")}</strong>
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

// ───────── Widgets ─────────

const WidgetBody = ({ appId, widget, result }: { appId: string; widget: ReportWidget; result: WidgetResult | undefined }) => {
  if (!result || result.type !== widget.type) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  if ("skipped" in result)
    return (
      <div className="empty">
        {tr(
          "Not computed: this report took too long. Narrow the date range or remove widgets.",
          "Sin calcular: este informe tardó demasiado. Acorta el rango de fechas o quita widgets.",
        )}
      </div>
    );
  switch (result.type) {
    case "kpi": {
      const metric = widget.type === "kpi" ? widget.metric : "sessions";
      return (
        <div className="tile">
          <div className="value">{formatMetric(metric, result.value)}</div>
          <div className="hint">{change(metric, result.value, result.previous) ?? "—"}</div>
        </div>
      );
    }
    case "trend": {
      const metric = widget.type === "trend" ? widget.metric : "sessions";
      return (
        <LineChart
          data={result.points}
          series={[{ key: "value", label: widgetTitle(widget), color: slot(0) }]}
          format={(v) => formatMetric(metric, v)}
        />
      );
    }
    case "top_events":
      return (
        <BarList
          rows={result.rows}
          label={(r) => r.name}
          value={(r) => r.count}
          format={(v) => int(v)}
          detail={(r) => tr(`${int(r.users)} users`, `${int(r.users)} usuarios`)}
        />
      );
    case "breakdown": {
      const metric = widget.type === "breakdown" ? widget.metric : "sessions";
      return (
        <BarList
          rows={result.rows}
          label={(r) => r.value}
          value={(r) => r.metric ?? 0}
          format={(v) => formatMetric(metric, v)}
          max={isRate(metric) ? 1 : undefined}
        />
      );
    }
    case "top_issues":
      return result.rows.length === 0 ? (
        <div className="empty">{tr("No issues in this period", "Sin incidencias en este periodo")}</div>
      ) : (
        <DataTable
          rows={result.rows}
          columns={[
            {
              key: "message",
              label: tr("Issue", "Incidencia"),
              render: (r) => <a href={`#/apps/${appId}/errors/${encodeURIComponent(r.id)}`}>{`${r.type}: ${r.message}`}</a>,
            },
            { key: "count", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.count) },
            { key: "users", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
          ]}
        />
      );
  }
};

// ───────── Downloads ─────────

const WidgetCsv = ({
  widget,
  result,
  ...button
}: {
  widget: ReportWidget;
  result: WidgetResult | undefined;
  report: string;
  range?: DayRange;
  disabled: boolean;
}) => {
  if (!result || result.type !== widget.type || "skipped" in result) return null;
  const title = widgetTitle(widget);
  const metric = "metric" in widget ? widget.metric : "sessions";
  const header = (label: string) => (isRate(metric) ? ratioHeader(label) : label);
  const download = <T,>(columns: Column<T>[], rows: T[]) => <CsvButton {...button} title={title} columns={columns} rows={rows} />;
  const plain = <T,>(label: string, value: (row: T) => string | number | null): Column<T> => ({
    key: label,
    label,
    render: value,
    value,
  });
  switch (result.type) {
    case "kpi":
      return download(
        [
          plain<typeof result>(tr("Metric", "Métrica"), () => title),
          plain<typeof result>(header(tr("Value", "Valor")), (r) => r.value),
          plain<typeof result>(header(tr("Previous period", "Periodo anterior")), (r) => r.previous),
        ],
        [result],
      );
    case "trend":
      return download<(typeof result.points)[number]>(
        [plain(tr("Day", "Día"), (r) => r.day), plain(header(METRIC_LABEL[metric]), (r) => r.value)],
        result.points,
      );
    case "top_events":
      return download<(typeof result.rows)[number]>(
        [
          plain(tr("Name", "Nombre"), (r) => r.name),
          plain(tr("Count", "Veces"), (r) => r.count),
          plain(tr("Users", "Usuarios"), (r) => r.users),
        ],
        result.rows,
      );
    case "breakdown":
      return download<(typeof result.rows)[number]>(
        [
          plain(widget.type === "breakdown" ? DIMENSION_LABEL[widget.dimension] : "", (r) => r.value),
          plain(header(METRIC_LABEL[metric]), (r) => r.metric),
        ],
        result.rows,
      );
    case "top_issues":
      // Error messages are free text from devices and can name people, so the file identifies issues without them.
      return download<(typeof result.rows)[number]>(
        [
          plain(tr("Issue ID", "ID de incidencia"), (r) => r.id),
          plain(tr("Type", "Tipo"), (r) => r.type),
          plain(tr("Events", "Eventos"), (r) => r.count),
          plain(tr("Fatal", "Fatales"), (r) => r.fatal),
          plain(tr("Users", "Usuarios"), (r) => r.users),
        ],
        result.rows,
      );
  }
};

// ───────── Report editor ─────────

const RangeControl = ({ range, onChange }: { range: ReportRange; onChange: (r: ReportRange) => void }) => {
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="row">
      <label className="field">
        <span>{tr("Date range", "Rango de fechas")}</span>
        <select
          value={range.type === "relative" ? String(range.days) : "custom"}
          onChange={(e) =>
            onChange(
              e.target.value === "custom"
                ? {
                    type: "absolute",
                    from: new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10),
                    to: today,
                  }
                : { type: "relative", days: Number(e.target.value) },
            )
          }
        >
          {RANGE_DAYS.map((d) => (
            <option key={d} value={d}>
              {tr(`Last ${d} days`, `Últimos ${d} días`)}
            </option>
          ))}
          <option value="custom">{tr("Custom dates", "Fechas personalizadas")}</option>
        </select>
      </label>
      {range.type === "absolute" && (
        <>
          <label className="field">
            <span>{tr("From", "Desde")}</span>
            <input type="date" value={range.from} max={range.to} onChange={(e) => onChange({ ...range, from: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("To", "Hasta")}</span>
            <input type="date" value={range.to} min={range.from} onChange={(e) => onChange({ ...range, to: e.target.value })} />
          </label>
        </>
      )}
    </div>
  );
};

const FilterChoices = ({
  legend,
  options,
  selected,
  max,
  onChange,
}: {
  legend: string;
  options: string[];
  selected: string[];
  max: number;
  onChange: (values: string[]) => void;
}) => {
  const all = [...new Set([...selected, ...options])];
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {all.length === 0 ? (
        <span className="muted small">{tr("No values seen in the last 90 days.", "Sin valores en los últimos 90 días.")}</span>
      ) : (
        all.map((value) => {
          const on = selected.includes(value);
          return (
            <label key={value} className="choice">
              <input
                type="checkbox"
                checked={on}
                disabled={!on && selected.length >= max}
                onChange={(e) => onChange(e.target.checked ? [...selected, value] : selected.filter((v) => v !== value))}
              />
              <span>{value}</span>
            </label>
          );
        })
      )}
    </fieldset>
  );
};

/** Runs the definition on the server whenever it changes, keeping the last result while the next one loads. */
const useReportRun = (appId: string, definition: ReportDefinition) => {
  const [run, setRun] = useState<ReportRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const key = JSON.stringify(definition);
  useEffect(() => {
    const id = ++seq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      api<ReportRun>(`/api/apps/${encodeURIComponent(appId)}/reports/preview`, { method: "POST", body: JSON.parse(key) })
        .then((r) => {
          if (id !== seq.current) return;
          setRun(r);
          setError(null);
        })
        .catch((e: unknown) => {
          if (id === seq.current) setError(errorText(e));
        })
        .finally(() => {
          if (id === seq.current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [appId, key]);
  return { run, error, loading };
};

const ReportEditor = ({
  appId,
  report,
  notice = "",
  onReload,
}: {
  appId: string;
  report: Report | null;
  /** Status to announce on mount, such as "Report saved." after the saved revision reloads. */
  notice?: string;
  onReload: (notice?: string) => void;
}) => {
  const access = useAccess();
  const canWrite = access.can("write");
  const editable = report ? report.canEdit : canWrite;
  const [draft, setDraft] = useState<ReportInput>(() => (report ? inputOf(report) : blankReport()));
  const [layout, setLayout] = useState(report === null);
  const [widgetEdit, setWidgetEdit] = useState<ReportWidget | "new" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const [status, setStatus] = useState(notice);
  const suggestions = useApi<ReportSuggestions>(`/api/apps/${encodeURIComponent(appId)}/reports/options`).data;
  const { run, error: runError, loading } = useReportRun(appId, draft.definition);
  const titleId = useId();
  const deleteTitle = useId();
  const base = `/api/apps/${encodeURIComponent(appId)}/reports`;
  const dirty = report === null || JSON.stringify(draft) !== JSON.stringify(inputOf(report));
  const widgets = draft.definition.widgets;
  const results = new Map((run?.widgets ?? []).map((w) => [w.id, w]));

  const setDefinition = (next: Partial<ReportDefinition>) => {
    setDraft((d) => ({ ...d, definition: { ...d.definition, ...next } }));
    setStatus("");
  };
  const setWidgets = (next: ReportWidget[]) => setDefinition({ widgets: next });

  const save = async () => {
    const problem = reportProblem(draft);
    if (problem) return setError({ message: problem, stale: false });
    setBusy(true);
    setError(null);
    try {
      if (report) {
        await api<Report>(`${base}/${encodeURIComponent(report.id)}`, {
          method: "PUT",
          body: { ...draft, revision: report.revision },
        });
        onReload(tr("Report saved.", "Informe guardado."));
      } else {
        const created = await api<Report>(base, { method: "POST", body: draft });
        go(`/apps/${appId}/reports/${created.id}`);
      }
    } catch (err) {
      setError({ message: errorText(err), stale: err instanceof ApiError && err.status === 409 });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!report) return;
    setBusy(true);
    try {
      await api(`${base}/${encodeURIComponent(report.id)}`, { method: "DELETE" });
      go(`/apps/${appId}/reports`);
    } catch (err) {
      setError({ message: errorText(err), stale: false });
      setDeleting(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <a href={`#/apps/${appId}/reports`} className="back-link">
        {tr("← All reports", "← Todos los informes")}
      </a>

      <section className="card stack" aria-labelledby={titleId}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id={titleId}>{draft.name.trim() || tr("New report", "Nuevo informe")}</h2>
          <span className="row">
            {report && (
              <span className="badge">
                {report.visibility === "shared" ? tr("Shared", "Compartido") : tr("Private", "Privado")}
              </span>
            )}
            {editable && (
              <button type="button" aria-pressed={layout} onClick={() => setLayout(!layout)}>
                {layout ? tr("Done editing", "Terminar edición") : tr("Edit report", "Editar informe")}
              </button>
            )}
          </span>
        </div>
        {report && (
          <p className="muted small" style={{ margin: 0 }}>
            {tr(
              `Created by ${report.owner.name ?? report.owner.id} · updated ${date(report.updatedAt)}`,
              `Creado por ${report.owner.name ?? report.owner.id} · actualizado ${date(report.updatedAt)}`,
            )}
          </p>
        )}
        {draft.description && !layout && <p style={{ margin: 0 }}>{draft.description}</p>}

        {layout && (
          <div className="grid cols-2">
            <label className="field">
              <span>{tr("Name", "Nombre")}</span>
              <input
                value={draft.name}
                maxLength={80}
                required
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </label>
            <label className="field">
              <span>{tr("Who can see it", "Quién puede verlo")}</span>
              <select
                value={draft.visibility}
                disabled={report !== null && !report.mine}
                onChange={(e) => setDraft((d) => ({ ...d, visibility: e.target.value as ReportInput["visibility"] }))}
              >
                <option value="private">{tr("Only me", "Solo yo")}</option>
                <option value="shared">{tr("Everyone with access to this app", "Todos los que acceden a esta app")}</option>
              </select>
            </label>
            <label className="field" style={{ gridColumn: "1 / -1" }}>
              <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
              <textarea
                value={draft.description}
                maxLength={500}
                rows={2}
                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              />
            </label>
          </div>
        )}

        <RangeControl range={draft.definition.range} onChange={(range) => setDefinition({ range })} />
        <details>
          <summary>
            {tr("Filters", "Filtros")}
            {draft.definition.filters.platforms.length + draft.definition.filters.appVersions.length > 0 &&
              ` (${draft.definition.filters.platforms.length + draft.definition.filters.appVersions.length})`}
          </summary>
          <div className="grid cols-2">
            <FilterChoices
              legend={tr("Platforms", "Plataformas")}
              options={suggestions?.platforms ?? []}
              selected={draft.definition.filters.platforms}
              max={MAX_PLATFORMS}
              onChange={(platforms) => setDefinition({ filters: { ...draft.definition.filters, platforms } })}
            />
            <FilterChoices
              legend={tr("App versions", "Versiones de la app")}
              options={suggestions?.appVersions ?? []}
              selected={draft.definition.filters.appVersions}
              max={MAX_VERSIONS}
              onChange={(appVersions) => setDefinition({ filters: { ...draft.definition.filters, appVersions } })}
            />
          </div>
        </details>

        {!editable && dirty && (
          <p className="notice" style={{ margin: 0 }}>
            {tr(
              "You can explore other dates and filters here, but you cannot save this report.",
              "Puedes explorar otras fechas y filtros aquí, pero no puedes guardar este informe.",
            )}
          </p>
        )}
        {error && (
          <div className="error-box" role="alert">
            {error.message}
            {error.stale && (
              <>
                {" "}
                <button type="button" onClick={() => onReload()}>
                  {tr("Reload report", "Recargar informe")}
                </button>
              </>
            )}
          </div>
        )}
        {editable && (
          <div className="row">
            <button
              type="button"
              className="primary"
              aria-disabled={busy || !dirty}
              onClick={() => !busy && dirty && void save()}
            >
              {busy
                ? tr("Saving…", "Guardando…")
                : report
                  ? tr("Save report", "Guardar informe")
                  : tr("Create report", "Crear informe")}
            </button>
            {report && dirty && (
              <button type="button" disabled={busy} onClick={() => setDraft(inputOf(report))}>
                {tr("Discard changes", "Descartar cambios")}
              </button>
            )}
            {report?.canDelete && (
              <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete report", "Borrar informe")}
              </button>
            )}
            {report && dirty && <span className="muted small">{tr("Unsaved changes", "Cambios sin guardar")}</span>}
          </div>
        )}
        <p role="status" className="small" style={{ margin: 0 }}>
          {status}
        </p>
      </section>

      {runError && (
        <div className="error-box" role="alert">
          {runError}
        </div>
      )}
      {run?.truncated && (
        <p className="notice" style={{ margin: 0 }}>
          {tr(
            "Some widgets were not computed because the report took too long.",
            "Algunos widgets no se calcularon porque el informe tardó demasiado.",
          )}
        </p>
      )}

      {widgets.length === 0 ? (
        <div className="empty">
          {tr("This report has no widgets yet.", "Este informe todavía no tiene widgets.")}
          {editable && !layout && ` ${tr("Choose Edit report to add some.", "Elige Editar informe para añadir alguno.")}`}
        </div>
      ) : (
        <div className="grid cols-2" aria-busy={loading}>
          {widgets.map((w, i) => {
            const title = widgetTitle(w);
            return (
              <section key={w.id} className="card" aria-label={title}>
                <div className="card-head">
                  <h2>{title}</h2>
                  <span className="sub">{rangeLabel(draft.definition.range)}</span>
                  <span className="spacer" />
                  {layout && (
                    <span className="row">
                      <button
                        type="button"
                        disabled={i === 0}
                        aria-label={tr(`Move ${title} up`, `Subir ${title}`)}
                        onClick={() => setWidgets(move(widgets, i, -1))}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={i === widgets.length - 1}
                        aria-label={tr(`Move ${title} down`, `Bajar ${title}`)}
                        onClick={() => setWidgets(move(widgets, i, 1))}
                      >
                        ↓
                      </button>
                      <button type="button" aria-label={tr(`Edit ${title}`, `Editar ${title}`)} onClick={() => setWidgetEdit(w)}>
                        {tr("Edit", "Editar")}
                      </button>
                      <button
                        type="button"
                        className="danger"
                        aria-label={tr(`Remove ${title}`, `Quitar ${title}`)}
                        onClick={() => setWidgets(widgets.filter((x) => x.id !== w.id))}
                      >
                        {tr("Remove", "Quitar")}
                      </button>
                    </span>
                  )}
                  <WidgetCsv
                    widget={w}
                    result={results.get(w.id)}
                    report={`${draft.name || "report"}-${title}`}
                    range={run ? { from: isoDay(run.range.from), to: isoDay(run.range.to) } : undefined}
                    disabled={loading || !!runError}
                  />
                </div>
                <WidgetBody appId={appId} widget={w} result={results.get(w.id)} />
              </section>
            );
          })}
        </div>
      )}

      {layout && widgetEdit === null && (
        <div className="row">
          <button type="button" disabled={widgets.length >= MAX_WIDGETS} onClick={() => setWidgetEdit("new")}>
            {tr("Add widget", "Añadir widget")}
          </button>
          {widgets.length >= MAX_WIDGETS && (
            <span className="muted small">
              {tr(`Reports hold up to ${MAX_WIDGETS} widgets.`, `Los informes admiten hasta ${MAX_WIDGETS} widgets.`)}
            </span>
          )}
        </div>
      )}
      {widgetEdit !== null && (
        <WidgetForm
          key={widgetEdit === "new" ? "new" : widgetEdit.id}
          widget={widgetEdit === "new" ? null : widgetEdit}
          events={suggestions?.events ?? []}
          onCancel={() => setWidgetEdit(null)}
          onSave={(w) => {
            setWidgets(widgetEdit === "new" ? [...widgets, w] : widgets.map((x) => (x.id === w.id ? w : x)));
            setWidgetEdit(null);
          }}
        />
      )}

      {deleting && report && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${report.name}"?`, `¿Borrar «${report.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
            {report.visibility === "shared"
              ? tr(
                  "Everyone who uses this report loses it. The data it shows is not deleted.",
                  "Todos los que usan este informe lo pierden. Los datos que muestra no se borran.",
                )
              : tr("The data it shows is not deleted.", "Los datos que muestra no se borran.")}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete report", "Borrar informe")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

const SavedReport = ({ appId, reportId }: { appId: string; reportId: string }) => {
  const { data, error, reload } = useApi<Report>(
    `/api/apps/${encodeURIComponent(appId)}/reports/${encodeURIComponent(reportId)}`,
  );
  const [notice, setNotice] = useState("");
  if (error)
    return (
      <div className="error-box" role="alert">
        {error} <a href={`#/apps/${appId}/reports`}>{tr("All reports", "Todos los informes")}</a>
      </div>
    );
  if (!data || data.id !== reportId) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  // A new revision starts a fresh draft from what was saved.
  return (
    <ReportEditor
      key={`${data.id}:${data.revision}`}
      appId={appId}
      report={data}
      notice={notice}
      onReload={(message = "") => {
        setNotice(message);
        reload();
      }}
    />
  );
};

// ───────── List ─────────

const ReportList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ reports: Report[] }>(`/api/apps/${encodeURIComponent(appId)}/reports`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
      </div>
    );
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Build your own dashboards from numbers, trends and top lists. Save them for yourself or share them with everyone who can see this app.",
            "Crea tus propios paneles con cifras, tendencias y listas. Guárdalos para ti o compártelos con todos los que ven esta app.",
          )}
        </p>
        {canWrite && (
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/reports/new`)}>
            {tr("New report", "Nuevo informe")}
          </button>
        )}
      </div>
      {data.reports.length === 0 ? (
        <div className="empty">
          {canWrite
            ? tr("No reports yet. Create one to get started.", "Todavía no hay informes. Crea uno para empezar.")
            : tr("No shared reports yet.", "Todavía no hay informes compartidos.")}
        </div>
      ) : (
        <DataTable
          rows={data.reports}
          onRowClick={(r) => go(`/apps/${appId}/reports/${r.id}`)}
          columns={[
            {
              key: "name",
              label: tr("Name", "Nombre"),
              render: (r) => (
                <a href={`#/apps/${appId}/reports/${encodeURIComponent(r.id)}`} onClick={(e) => e.stopPropagation()}>
                  {r.name}
                </a>
              ),
            },
            {
              key: "visibility",
              label: tr("Visibility", "Visibilidad"),
              render: (r) => (
                <span className="badge">{r.visibility === "shared" ? tr("Shared", "Compartido") : tr("Private", "Privado")}</span>
              ),
            },
            {
              key: "owner",
              label: tr("Owner", "Propietario"),
              render: (r) => (r.mine ? tr("You", "Tú") : (r.owner.name ?? "—")),
            },
            { key: "range", label: tr("Date range", "Rango de fechas"), render: (r) => rangeLabel(r.definition.range) },
            { key: "widgets", label: "Widgets", num: true, render: (r) => int(r.definition.widgets.length) },
            { key: "updated", label: tr("Updated", "Actualizado"), render: (r) => date(r.updatedAt) },
          ]}
        />
      )}
    </div>
  );
};

export const ReportsTab = ({ app, sub }: TabProps) => {
  const id = sub[0];
  if (!id) return <ReportList appId={app.id} />;
  if (id === "new") return <ReportEditor key="new" appId={app.id} report={null} onReload={() => undefined} />;
  return <SavedReport key={id} appId={app.id} reportId={id} />;
};
