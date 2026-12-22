import "../styles/explore.css";
import { ArrowDown, ArrowUp } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
import { BarList, type Column, DataTable } from "../charts.tsx";
import { CsvButton, CsvMenu, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, isoDay } from "../csv.ts";
import { Dialog } from "../Dialog.tsx";
import { compact, counted, date, int, pct, platformName, shortDay } from "../format.ts";
import { go, useApi, useExtra, useReleases } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import { type Channel, crashFreeDomain, Recorder, RecorderTable } from "../recorder.tsx";
import { Change, Loading, PageAction, Section } from "../section.tsx";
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
  crash_free_sessions: tr("Crash-free sessions", "Sesiones sin fallos"),
  events: tr("Events", "Eventos"),
  errors: tr("Errors", "Errores"),
  crashes: tr("Crashes", "Cierres"),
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
      return w.fatalOnly ? tr("Top crashes", "Cierres principales") : TYPE_LABEL.top_issues;
  }
};

/** How a KPI compares with the period before it: a relative change for counts, points for rates. */
export const change = (metric: ReportMetric, value: number | null, previous: number | null) => {
  if (value === null || previous === null) return null;
  if (isRate(metric)) {
    const points = (value - previous) * 100;
    return tr(
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} pts vs previous period`,
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} p. p. frente al periodo anterior`,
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

/** A new report that already answers a common question. `create` fills in the draft; nothing is saved until then. */
export const startingPoints: { id: string; shows: string; create: () => ReportInput }[] = (
  [
    {
      id: "health",
      name: tr("Weekly health", "Salud semanal"),
      shows: tr(
        "Active users, sessions, crash-free sessions, and sessions per day.",
        "Usuarios activos, sesiones, sesiones sin fallos y sesiones por día.",
      ),
      days: 7,
      widgets: [
        { id: "users", type: "kpi", metric: "active_users" },
        { id: "sessions", type: "kpi", metric: "sessions" },
        { id: "crash-free", type: "kpi", metric: "crash_free_sessions" },
        { id: "trend", type: "trend", metric: "sessions" },
      ],
    },
    {
      id: "release",
      name: tr("Release check", "Revisión de versión"),
      shows: tr(
        "Crash-free sessions by app version, and the crashes that happen most.",
        "Sesiones sin fallos por versión de la app y los cierres más frecuentes.",
      ),
      days: 7,
      widgets: [
        { id: "versions", type: "breakdown", dimension: "app_version", metric: "crash_free_sessions", limit: 10 },
        { id: "crashes", type: "top_issues", fatalOnly: true, limit: 10 },
      ],
    },
    {
      id: "growth",
      name: tr("Growth", "Crecimiento"),
      shows: tr(
        "Active users, sessions, top events, and sessions by platform.",
        "Usuarios activos, sesiones, eventos principales y sesiones por plataforma.",
      ),
      days: 30,
      widgets: [
        { id: "users", type: "kpi", metric: "active_users" },
        { id: "sessions", type: "kpi", metric: "sessions" },
        { id: "events", type: "top_events", kind: "track", limit: 10 },
        { id: "platforms", type: "breakdown", dimension: "platform", metric: "sessions", limit: 10 },
      ],
    },
  ] satisfies { id: string; name: string; shows: string; days: number; widgets: ReportWidget[] }[]
).map(({ id, name, shows, days, widgets }) => ({
  id,
  shows,
  create: () => ({
    ...blankReport(),
    name,
    definition: { range: { type: "relative", days }, filters: { platforms: [], appVersions: [] }, widgets },
  }),
}));

/** Widgets that share one part of the page. */
export interface WidgetBlock {
  kind: "kpis" | "trends" | "lists";
  widgets: ReportWidget[];
}

/**
 * Groups neighbors of the same kind, always in the saved order: up to four figures in a row, up to four trends in one
 * recorder, and lists side by side. Two trends with one title stay apart, because a recorder tells its channels by name.
 */
export const groupWidgets = (widgets: readonly ReportWidget[]): WidgetBlock[] => {
  const blocks: WidgetBlock[] = [];
  for (const widget of widgets) {
    const kind = widget.type === "kpi" ? "kpis" : widget.type === "trend" ? "trends" : "lists";
    const last = blocks.at(-1);
    const joins =
      last?.kind === kind &&
      (kind === "lists" || last.widgets.length < 4) &&
      (kind !== "trends" || last.widgets.every((w) => widgetTitle(w) !== widgetTitle(widget)));
    if (joins) last.widgets.push(widget);
    else blocks.push({ kind, widgets: [widget] });
  }
  return blocks;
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

// ───────── Widgets ─────────

type Results = Map<string, WidgetResult>;
type MetricWidget = Extract<ReportWidget, { type: "kpi" | "trend" }>;
type ListWidget = Exclude<ReportWidget, { type: "kpi" | "trend" }>;
const isMetric = (w: ReportWidget): w is MetricWidget => w.type === "kpi" || w.type === "trend";
const isList = (w: ReportWidget): w is ListWidget => !isMetric(w);

const NoResult = ({ why, height }: { why: "loading" | "skipped"; height?: number }) =>
  why === "loading" ? (
    <Loading rows={1} height={height} />
  ) : (
    <p className="empty">
      {tr(
        "Not computed: this report took too long. Narrow the date range or remove widgets.",
        "Sin calcular: este informe tardó demasiado. Acorta el rango de fechas o quita widgets.",
      )}
    </p>
  );

const Kpi = ({ widget, results }: { widget: MetricWidget; results: Results }) => {
  const result = results.get(widget.id);
  if (result?.type !== "kpi") return <NoResult why="loading" height={50} />;
  if ("skipped" in result) return <NoResult why="skipped" />;
  return (
    <>
      <p className="figure">{formatMetric(widget.metric, result.value)}</p>
      <p className="sub">{change(widget.metric, result.value, result.previous) ?? "—"}</p>
    </>
  );
};

const ListBody = ({ appId, widget, results }: { appId: string; widget: ListWidget; results: Results }) => {
  const result = results.get(widget.id);
  if (!result || result.type !== widget.type) return <NoResult why="loading" height={160} />;
  if ("skipped" in result) return <NoResult why="skipped" />;
  switch (result.type) {
    case "top_events":
      return (
        <BarList
          rows={result.rows}
          mono={widget.type === "top_events" && widget.kind === "track"}
          label={(r) => r.name}
          value={(r) => r.count}
          format={(v) => int(v)}
          detail={(r) => counted(r.users, tr("user", "usuario"), tr("users", "usuarios"))}
        />
      );
    case "breakdown": {
      const metric = widget.type === "breakdown" ? widget.metric : "sessions";
      const platforms = widget.type === "breakdown" && widget.dimension === "platform";
      return (
        <BarList
          rows={result.rows}
          label={(r) => (platforms ? platformName(r.value) : r.value)}
          value={(r) => r.metric ?? 0}
          format={(v) => formatMetric(metric, v)}
          max={isRate(metric) ? 1 : undefined}
        />
      );
    }
    case "top_issues":
      return result.rows.length === 0 ? (
        <p className="empty">{tr("No issues in this period", "Sin incidencias en este periodo")}</p>
      ) : (
        <DataTable
          rows={result.rows}
          columns={[
            {
              key: "message",
              label: tr("Issue", "Incidencia"),
              render: (r) => (
                <a className="go" href={`#/apps/${appId}/errors/${encodeURIComponent(r.id)}`}>{`${r.type}: ${r.message}`}</a>
              ),
            },
            { key: "count", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.count) },
            { key: "users", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
          ]}
        />
      );
    default:
      return null;
  }
};

/** What the recorder needs beyond the trends themselves. */
interface TrendExtras {
  /** The figure of each trend for the whole period, by widget ID. */
  totals: Results;
  days: number;
  releases: ReturnType<typeof useReleases>["flags"];
}

const Trends = ({
  widgets,
  results,
  extras,
  section,
}: {
  widgets: MetricWidget[];
  results: Results;
  extras: TrendExtras;
  /** Draws the heading too. While editing, each block has its own. */
  section?: boolean;
}) => {
  const ready = widgets.flatMap((widget) => {
    const result = results.get(widget.id);
    return result?.type === "trend" && !("skipped" in result) ? [{ widget, points: result.points }] : [];
  });
  const missing = widgets.filter((widget) => !ready.some((r) => r.widget === widget));
  const days = ready[0]?.points.map((p) => p.day) ?? [];
  const channels = ready.map(({ widget, points }): Channel => {
    const total = extras.totals.get(widget.id);
    const figure = total?.type === "kpi" && !("skipped" in total) ? total : null;
    const values = points.map((p) => p.value);
    const rate = isRate(widget.metric);
    const bad = widget.metric === "errors" || widget.metric === "crashes";
    return {
      name: widgetTitle(widget),
      values,
      kind: bad ? "bars" : "line",
      format: (v) => formatMetric(widget.metric, v),
      domain: rate ? crashFreeDomain(values) : undefined,
      reading: figure ? (rate ? pct(figure.value) : compact(figure.value)) : "—",
      change: (
        <Change
          now={figure?.value}
          before={figure?.previous}
          days={extras.days}
          unit={rate ? "points" : "percent"}
          worse={rate ? "down" : bad ? "up" : undefined}
        />
      ),
    };
  });
  const names = channels.map((c) => c.name).join(", ");
  const body = (
    <>
      {ready.length > 0 && (
        <Recorder days={days} channels={channels} releases={extras.releases} label={tr("Per day: ", "Por día: ") + names} />
      )}
      {missing.map((widget) => (
        <section key={widget.id} aria-label={widgetTitle(widget)}>
          {section && widgets.length > 1 && <h3>{widgetTitle(widget)}</h3>}
          <NoResult why={results.get(widget.id) ? "skipped" : "loading"} height={88} />
        </section>
      ))}
    </>
  );
  if (!section) return body;
  return (
    <Section
      title={widgets.length === 1 ? widgetTitle(widgets[0] as MetricWidget) : tr("Day by day", "Día a día")}
      table={ready.length > 0 && <RecorderTable days={days} channels={channels} />}
    >
      {body}
    </Section>
  );
};

/** A report as people read it: figures in rows, trends on one time axis and lists side by side. */
const ReportBlocks = ({
  appId,
  widgets,
  results,
  extras,
}: {
  appId: string;
  widgets: ReportWidget[];
  results: Results;
  extras: TrendExtras;
}) =>
  groupWidgets(widgets).map((block) => {
    const key = block.widgets[0]?.id;
    if (block.kind === "trends")
      return <Trends key={key} section widgets={block.widgets.filter(isMetric)} results={results} extras={extras} />;
    if (block.kind === "kpis")
      return (
        <div key={key} className="sec">
          <div className="readings">
            {block.widgets.filter(isMetric).map((w) => (
              <section key={w.id} aria-label={widgetTitle(w)}>
                <h3 className="report-kpi">{widgetTitle(w)}</h3>
                <Kpi widget={w} results={results} />
              </section>
            ))}
          </div>
        </div>
      );
    return (
      <div key={key} className="cols">
        {block.widgets.filter(isList).map((w) => (
          <Section key={w.id} title={widgetTitle(w)} label={widgetTitle(w)}>
            <ListBody appId={appId} widget={w} results={results} />
          </Section>
        ))}
      </div>
    );
  });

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

// ───────── Report ─────────

const RangeControl = ({ range, onChange }: { range: ReportRange; onChange: (r: ReportRange) => void }) => {
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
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
    </>
  );
};

const FilterChoices = ({
  legend,
  options,
  selected,
  max,
  name = (value) => value,
  onChange,
}: {
  legend: string;
  options: string[];
  selected: string[];
  max: number;
  name?: (value: string) => string;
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
              <span>{name(value)}</span>
            </label>
          );
        })
      )}
    </fieldset>
  );
};

const isRun = (x: unknown): x is ReportRun => Array.isArray((x as ReportRun | null)?.widgets);
const byId = (run: ReportRun | null): Results => new Map((run?.widgets ?? []).map((w) => [w.id, w]));

/** Runs the definition on the server whenever it changes, keeping the last result while the next one loads. */
const useReportRun = (appId: string, definition: ReportDefinition) => {
  const [run, setRun] = useState<ReportRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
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
  }, [appId, key, attempt]);
  return { run, error, loading, retry: () => setAttempt((n) => n + 1) };
};

/**
 * What a recorder adds to the trends of a report: the figure of each one for the whole period with its change, and the
 * releases. Both arrive after the report and are left out when they fail.
 */
const useTrendExtras = (appId: string, definition: ReportDefinition, run: ReportRun | null): TrendExtras => {
  const trends = definition.widgets.filter(isMetric).filter((w) => w.type === "trend");
  const needed = run !== null && trends.length > 0;
  const totals = useExtra(needed ? `/api/apps/${encodeURIComponent(appId)}/reports/preview` : null, isRun, {
    range: definition.range,
    filters: definition.filters,
    widgets: trends.map(({ id, metric, event }) => ({ id, type: "kpi", metric, ...(event ? { event } : {}) })),
  }).data;
  const age = run ? Math.ceil((Date.now() - run.range.from) / 86_400_000) : 1;
  const releases = useReleases(appId, needed ? Math.min(Math.max(age, 1), 365) : null).flags;
  return { totals: byId(totals), days: run?.range.days ?? 1, releases };
};

/** "Nov 22 to Dec 21": the days the figures cover, and what they are compared with when they show a change. */
const reportPeriod = (run: ReportRun) => {
  const from = shortDay(isoDay(run.range.from));
  const to = shortDay(isoDay(run.range.to));
  const compared = run.widgets.some((w) => w.type === "kpi" && "previous" in w && w.previous !== null);
  return compared
    ? tr(
        `${from} to ${to}, compared with the ${run.range.days} days before`,
        `Del ${from} al ${to}, comparado con los ${run.range.days} días anteriores`,
      )
    : tr(`${from} to ${to}`, `Del ${from} al ${to}`);
};

const visibilityName = (visibility: ReportInput["visibility"]) =>
  visibility === "shared" ? tr("Shared", "Compartido") : tr("Private", "Privado");

const ReportEditor = ({
  appId,
  report,
  start,
  notice = "",
  onReload,
}: {
  appId: string;
  report: Report | null;
  /** What a new report starts from, instead of the blank one. */
  start?: ReportInput | null;
  /** Status to announce on mount, such as "Report saved." after the saved revision reloads. */
  notice?: string;
  onReload: (notice?: string) => void;
}) => {
  const access = useAccess();
  const canWrite = access.can("write");
  const editable = report ? report.canEdit : canWrite;
  const [draft, setDraft] = useState<ReportInput>(() => (report ? inputOf(report) : (start ?? blankReport())));
  const [layout, setLayout] = useState(report === null);
  const [filtering, setFiltering] = useState(false);
  const [widgetEdit, setWidgetEdit] = useState<ReportWidget | "new" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean; name?: boolean } | null>(null);
  const [status, setStatus] = useState(notice);
  const suggestions = useApi<ReportSuggestions>(`/api/apps/${encodeURIComponent(appId)}/reports/options`).data;
  const { run, error: runError, loading, retry } = useReportRun(appId, draft.definition);
  const extras = useTrendExtras(appId, draft.definition, run);
  const deleteTitle = useId();
  const filterPanel = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const base = `/api/apps/${encodeURIComponent(appId)}/reports`;
  const dirty = report === null || JSON.stringify(draft) !== JSON.stringify(inputOf(report));
  const widgets = draft.definition.widgets;
  const filters = draft.definition.filters;
  const filterCount = filters.platforms.length + filters.appVersions.length;
  const results = byId(run);

  // Saving loads the new revision into a fresh page, so the reader starts again at its title.
  useEffect(() => {
    if (notice) title.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (error?.name) name.current?.focus();
  }, [error]);
  // Moving, removing or closing something takes the focused button with it.
  useLayoutEffect(() => {
    if (!focus) return;
    (root.current?.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`) ?? title.current)?.focus();
    setFocus(null);
  }, [focus]);

  const setDefinition = (next: Partial<ReportDefinition>) => {
    setDraft((d) => ({ ...d, definition: { ...d.definition, ...next } }));
    setStatus("");
  };
  const setWidgets = (next: ReportWidget[], message: string, focused: string) => {
    setDefinition({ widgets: next });
    setStatus(message);
    setFocus(focused);
  };
  const setFilters = (next: Partial<ReportDefinition["filters"]>) => setDefinition({ filters: { ...filters, ...next } });

  const save = async () => {
    const problem = reportProblem(draft);
    if (problem) {
      const nameless = !draft.name.trim() || draft.name.trim().length > 80;
      if (nameless) setLayout(true);
      return setError({ message: problem, stale: false, name: nameless });
    }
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

  const discard = () => {
    if (!report) return go(`/apps/${appId}/reports`);
    setDraft(inputOf(report));
    setWidgetEdit(null);
    setError(null);
    setStatus(tr("Changes discarded.", "Cambios descartados."));
    title.current?.focus();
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

  const errorBox = error && (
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
  );
  const unsaved = editable && dirty;
  const range = run ? { from: isoDay(run.range.from), to: isoDay(run.range.to) } : undefined;
  const files = widgets.map((w) => (
    <WidgetCsv
      key={w.id}
      widget={w}
      result={results.get(w.id)}
      report={`${draft.name || "report"}-${widgetTitle(w)}`}
      range={range}
      disabled={loading || !!runError}
    />
  ));

  const block = (w: ReportWidget, i: number) => {
    const name = widgetTitle(w);
    if (widgetEdit !== "new" && widgetEdit?.id === w.id) return widgetForm(w);
    const place = (delta: number, action: string) => () => {
      const to = i + delta;
      if (to < 0 || to >= widgets.length) return;
      setWidgets(
        move(widgets, i, delta),
        tr(`${name} is now ${to + 1} of ${widgets.length}.`, `${name} es ahora ${to + 1} de ${widgets.length}.`),
        `${action}-${w.id}`,
      );
    };
    const next = widgets[i + 1] ?? widgets[i - 1];
    return (
      <section key={w.id} className={`report-block${w.type === "trend" ? " wide" : ""}`} aria-label={name}>
        <div className="report-block-head">
          <h3>{name}</h3>
          <span className="row-actions">
            <button
              type="button"
              className="quiet"
              data-focus={`up-${w.id}`}
              aria-disabled={i === 0}
              aria-label={tr(`Move ${name} up`, `Subir ${name}`)}
              onClick={place(-1, "up")}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`down-${w.id}`}
              aria-disabled={i === widgets.length - 1}
              aria-label={tr(`Move ${name} down`, `Bajar ${name}`)}
              onClick={place(1, "down")}
            >
              <ArrowDown size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`edit-${w.id}`}
              aria-label={tr(`Edit ${name}`, `Editar ${name}`)}
              onClick={() => setWidgetEdit(w)}
            >
              {tr("Edit", "Editar")}
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`remove-${w.id}`}
              aria-label={tr(`Remove ${name}`, `Quitar ${name}`)}
              onClick={() =>
                setWidgets(
                  widgets.filter((x) => x.id !== w.id),
                  tr(`${name} removed.`, `${name}: quitado.`),
                  next ? `remove-${next.id}` : "add",
                )
              }
            >
              {tr("Remove", "Quitar")}
            </button>
          </span>
        </div>
        {isList(w) ? (
          <ListBody appId={appId} widget={w} results={results} />
        ) : w.type === "trend" ? (
          <Trends widgets={[w]} results={results} extras={extras} />
        ) : (
          <Kpi widget={w} results={results} />
        )}
      </section>
    );
  };

  const widgetForm = (widget: ReportWidget | null) => {
    const back = widget ? `edit-${widget.id}` : "add";
    return (
      <WidgetForm
        key={widget?.id ?? "new"}
        widget={widget}
        events={suggestions?.events ?? []}
        onCancel={() => {
          setWidgetEdit(null);
          setFocus(back);
        }}
        onSave={(w) => {
          setWidgetEdit(null);
          setWidgets(
            widget ? widgets.map((x) => (x.id === w.id ? w : x)) : [...widgets, w],
            widget
              ? tr(`${widgetTitle(w)} updated.`, `${widgetTitle(w)}: actualizado.`)
              : tr(`${widgetTitle(w)} added.`, `${widgetTitle(w)}: añadido.`),
            back,
          );
        }}
      />
    );
  };

  return (
    <div className="stack" ref={root}>
      <div className="explore-intro">
        <a href={`#/apps/${appId}/reports`} className="explore-back">
          {tr("← All reports", "← Todos los informes")}
        </a>
        <div className="explore-head">
          <h2 className="explore-title" ref={title} tabIndex={-1}>
            {draft.name.trim() || tr("New report", "Nuevo informe")}
          </h2>
          <span className="explore-actions">
            {editable && report && (
              <button type="button" onClick={() => setLayout(!layout)}>
                {layout ? tr("Done editing", "Terminar edición") : tr("Edit report", "Editar informe")}
              </button>
            )}
            {editable && report?.canDelete && (
              <button type="button" className="quiet explore-danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete report", "Borrar informe")}
              </button>
            )}
          </span>
        </div>
        {draft.description && !layout && <p className="explore-lead">{draft.description}</p>}
        <p className="sub">
          {report && (
            <>
              <span>{visibilityName(draft.visibility)}</span>
              {". "}
              {tr(
                `Created by ${report.owner.name ?? report.owner.id}, updated ${date(report.updatedAt)}.`,
                `Creado por ${report.owner.name ?? report.owner.id}, actualizado ${date(report.updatedAt)}.`,
              )}
            </>
          )}
        </p>
        <p role="status" className="sub">
          {status}
        </p>
      </div>

      {layout && (
        <fieldset className="card explore-panel" disabled={busy}>
          <legend className="visually-hidden">{tr("Name and access", "Nombre y acceso")}</legend>
          <div className="explore-fields">
            <label className="field">
              <span>{tr("Name", "Nombre")}</span>
              <input
                ref={name}
                value={draft.name}
                maxLength={80}
                required
                aria-invalid={error?.name || undefined}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, name: e.target.value }));
                  setError(null);
                }}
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
            <label className="field wide">
              <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
              <textarea
                value={draft.description}
                maxLength={500}
                rows={2}
                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              />
            </label>
          </div>
        </fieldset>
      )}

      <div className="report-controls">
        <div className="explore-toolbar">
          <RangeControl range={draft.definition.range} onChange={(range) => setDefinition({ range })} />
          <button type="button" aria-expanded={filtering} aria-controls={filterPanel} onClick={() => setFiltering(!filtering)}>
            {tr("Filters", "Filtros")}
            {filterCount > 0 && ` (${filterCount})`}
          </button>
          {run && <span className="period">{reportPeriod(run)}</span>}
          <span className="spacer" />
          <div className="tools">
            <CsvMenu>{files}</CsvMenu>
          </div>
        </div>
        {filterCount > 0 && (
          <p className="report-tags">
            {tr("Only", "Solo")}
            {filters.platforms.map((p) => (
              <span key={`p-${p}`} className="tag">
                {platformName(p)}
              </span>
            ))}
            {filters.appVersions.map((v) => (
              <span key={`v-${v}`} className="tag">
                {v}
              </span>
            ))}
            <button
              type="button"
              className="link-button"
              onClick={() => setDefinition({ filters: { platforms: [], appVersions: [] } })}
            >
              {tr("Clear filters", "Quitar filtros")}
            </button>
          </p>
        )}
        <div id={filterPanel} className="report-filters" hidden={!filtering}>
          <FilterChoices
            legend={tr("Platforms", "Plataformas")}
            options={suggestions?.platforms ?? []}
            selected={filters.platforms}
            max={MAX_PLATFORMS}
            onChange={(platforms) => setFilters({ platforms })}
          />
          <FilterChoices
            legend={tr("App versions", "Versiones de la app")}
            options={suggestions?.appVersions ?? []}
            selected={filters.appVersions}
            max={MAX_VERSIONS}
            onChange={(appVersions) => setFilters({ appVersions })}
          />
        </div>
        {!editable && dirty && (
          <p className="notice">
            {tr(
              "You can explore other dates and filters here, but you cannot save this report.",
              "Puedes explorar otras fechas y filtros aquí, pero no puedes guardar este informe.",
            )}
          </p>
        )}
      </div>

      {!unsaved && errorBox}
      {runError && (
        <div className="error-box" role="alert">
          {runError}{" "}
          <button type="button" onClick={retry}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {run?.truncated && (
        <p className="notice">
          {tr(
            "Some widgets were not computed because the report took too long.",
            "Algunos widgets no se calcularon porque el informe tardó demasiado.",
          )}
        </p>
      )}

      {widgets.length === 0 && (
        <p className="empty">
          {tr("This report has no widgets yet.", "Este informe todavía no tiene widgets.")}
          {editable && !layout && ` ${tr("Choose Edit report to add some.", "Elige Editar informe para añadir alguno.")}`}
        </p>
      )}
      {layout ? (
        <div className="report-edit">
          {widgets.map(block)}
          {widgetEdit === "new" ? (
            widgetForm(null)
          ) : (
            <div className="row wide">
              <button
                type="button"
                data-focus="add"
                disabled={widgets.length >= MAX_WIDGETS}
                onClick={() => {
                  setWidgetEdit("new");
                  setStatus("");
                }}
              >
                {tr("Add widget", "Añadir widget")}
              </button>
              {widgets.length >= MAX_WIDGETS && (
                <span className="muted small">
                  {tr(`Reports hold up to ${MAX_WIDGETS} widgets.`, `Los informes admiten hasta ${MAX_WIDGETS} widgets.`)}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className={`stack report-body${loading && run ? " loading" : ""}`} aria-busy={loading}>
          <ReportBlocks appId={appId} widgets={widgets} results={results} extras={extras} />
        </div>
      )}

      {unsaved && (
        <div className="explore-bar">
          {errorBox}
          <div className="explore-bar-row">
            {report && <span className="explore-unsaved">{tr("Unsaved changes", "Cambios sin guardar")}</span>}
            <button type="button" className="primary" aria-disabled={busy} onClick={() => !busy && void save()}>
              {busy
                ? tr("Saving…", "Guardando…")
                : report
                  ? tr("Save report", "Guardar informe")
                  : tr("Create report", "Crear informe")}
            </button>
            <button type="button" disabled={busy} onClick={discard}>
              {report ? tr("Discard changes", "Descartar cambios") : tr("Cancel", "Cancelar")}
            </button>
          </div>
        </div>
      )}

      {deleting && report && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${report.name}"?`, `¿Borrar «${report.name}»?`)}</h2>
          <p>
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
  if (!data || data.id !== reportId) return <Loading rows={4} height={72} />;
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

/** What each saved report answers: how it is named, who can open it and what it holds. */
const reportColumns = (appId: string): Column<Report>[] => [
  {
    key: "name",
    label: tr("Name", "Nombre"),
    render: (r) => (
      <>
        <a className="go" href={`#/apps/${appId}/reports/${encodeURIComponent(r.id)}`}>
          {r.name}
        </a>
        {r.description && <p className="explore-detail">{r.description}</p>}
      </>
    ),
  },
  {
    key: "visibility",
    label: tr("Who can see it", "Quién puede verlo"),
    render: (r) => (
      <>
        <span>{visibilityName(r.visibility)}</span>
        <span className="muted">
          {" "}
          {r.mine ? tr("by you", "por ti") : r.owner.name && tr(`by ${r.owner.name}`, `por ${r.owner.name}`)}
        </span>
      </>
    ),
  },
  { key: "range", label: tr("Date range", "Rango de fechas"), render: (r) => rangeLabel(r.definition.range) },
  { key: "widgets", label: "Widgets", num: true, render: (r) => int(r.definition.widgets.length) },
  { key: "updated", label: tr("Updated", "Actualizado"), num: true, render: (r) => date(r.updatedAt) },
];

const ReportList = ({ appId, onNew }: { appId: string; onNew: (start: ReportInput | null) => void }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ reports: Report[] }>(`/api/apps/${encodeURIComponent(appId)}/reports`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  const saved = tr("Saved reports", "Informes guardados");
  if (!data)
    return (
      <Section title={saved}>
        <Loading rows={4} height={56} />
      </Section>
    );
  let content: ReactNode;
  if (data.reports.length > 0)
    content = (
      <Section title={saved}>
        <DataTable rows={data.reports} columns={reportColumns(appId)} limit={10} />
      </Section>
    );
  else if (canWrite)
    content = (
      <Section title={tr("Start with one of these", "Empieza con uno de estos")}>
        <p className="explore-lead">
          {tr(
            "No reports yet. A report keeps the figures, trends and lists you look at most on one page, for you or for everyone who can see this app. Nothing is saved until you create it.",
            "Todavía no hay informes. Un informe reúne en una página las cifras, tendencias y listas que más miras, para ti o para todos los que ven esta app. Nada se guarda hasta que lo crees.",
          )}
        </p>
        <div className="report-starts">
          {startingPoints.map((point) => {
            const { name } = point.create();
            return (
              <div key={point.id}>
                <div>
                  <h3>{name}</h3>
                  <p className="sub">{point.shows}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNew(point.create())}
                  aria-label={tr(`Use this: ${name}`, `Usar este: ${name}`)}
                >
                  {tr("Use this", "Usar este")}
                </button>
              </div>
            );
          })}
        </div>
      </Section>
    );
  else
    content = (
      <Section title={saved}>
        <p className="empty">
          {tr(
            "No shared reports yet. People who can edit this app can share theirs here.",
            "Todavía no hay informes compartidos. Quien puede editar esta app puede compartir aquí los suyos.",
          )}
        </p>
      </Section>
    );
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => onNew(null)}>
            {tr("New report", "Nuevo informe")}
          </button>
        </PageAction>
      )}
      {content}
    </>
  );
};

export const ReportsTab = ({ app, sub }: TabProps) => {
  const [start, setStart] = useState<ReportInput | null>(null);
  const id = sub[0];
  if (!id)
    return (
      <ReportList
        appId={app.id}
        onNew={(next) => {
          setStart(next);
          go(`/apps/${app.id}/reports/new`);
        }}
      />
    );
  if (id === "new") return <ReportEditor key="new" appId={app.id} report={null} start={start} onReload={() => undefined} />;
  return <SavedReport key={id} appId={app.id} reportId={id} />;
};
