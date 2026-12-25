// Draws the blocks of a report: figures, trends and lists.
import type { ReportWidget, WidgetResult } from "../../api.ts";
import { BarList, DataTable } from "../../charts.tsx";
import { compact, counted, int, pct, platformName } from "../../format.ts";
import { useReleases } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { type Channel, crashFreeDomain, Recorder, RecorderTable } from "../../recorder.tsx";
import { Change, Loading, Section } from "../../section.tsx";
import { change, formatMetric, isRate, widgetTitle } from "./model.ts";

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

export type Results = Map<string, WidgetResult>;
type MetricWidget = Extract<ReportWidget, { type: "kpi" | "trend" }>;
type ListWidget = Exclude<ReportWidget, { type: "kpi" | "trend" }>;
export const isMetric = (w: ReportWidget): w is MetricWidget => w.type === "kpi" || w.type === "trend";
export const isList = (w: ReportWidget): w is ListWidget => !isMetric(w);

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

export const Kpi = ({ widget, results }: { widget: MetricWidget; results: Results }) => {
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

export const ListBody = ({ appId, widget, results }: { appId: string; widget: ListWidget; results: Results }) => {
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
export interface TrendExtras {
  /** The figure of each trend for the whole period, by widget ID. */
  totals: Results;
  days: number;
  releases: ReturnType<typeof useReleases>["flags"];
}

export const Trends = ({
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
export const ReportBlocks = ({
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
