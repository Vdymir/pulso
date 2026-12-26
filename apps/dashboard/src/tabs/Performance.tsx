import "../styles/decide.css";
import type { TabProps } from "../AppView.tsx";
import type { Performance } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { CsvButton, CsvMenu, ratioHeader } from "../CsvButton.tsx";
import { lastDays, spanOf } from "../csv.ts";
import { counted, int, ms, pct } from "../format.ts";
import { useApi, useReleases } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Recorder } from "../recorder.tsx";
import { Loading, type Reading, Readings, Section } from "../section.tsx";
import { PerformanceReleasesSection } from "./PerformanceReleases.tsx";
import { TracesSection } from "./Traces.tsx";

const STARTUP_TYPE: Record<string, string> = {
  cold: tr("Cold", "En frío"),
  warm: tr("Warm", "En caliente"),
  unknown: tr("Not reported", "Sin indicar"),
};

const TREND_LABEL: Record<string, string> = {
  "app.start": tr("App startup", "Arranque de la app"),
  "web.lcp": "LCP (web)",
  "web.inp": "INP (web)",
};

type Quantiles = { count: number; p50: number | null; p75: number | null; p95: number | null };
/** The samples and percentile columns of the startup and screen tables. */
const percentileColumns = <T extends Quantiles>(countLabel: string): Column<T>[] => [
  { key: "c", label: countLabel, num: true, render: (r) => int(r.count), value: (r) => r.count },
  ...(["p50", "p75", "p95"] as const).map((p): Column<T> => ({
    key: p,
    label: p,
    num: true,
    render: (r) => ms(r[p]),
    csvLabel: `${p} (ms)`,
    value: (r) => r[p],
  })),
];

/** The four figures at the top, from the ones this app reports. Percentiles of several routes cannot be combined. */
export const readings = (data: Performance): Reading[] => {
  const cold = data.startup?.find((s) => s.type === "cold");
  const p75 = (name: string) => data.metrics.find((m) => m.name === name)?.p75 ?? null;
  const slowest = [...(data.screens ?? [])].filter((s) => s.p75 !== null).sort((a, b) => (b.p75 ?? 0) - (a.p75 ?? 0))[0];
  const requests = data.http.reduce((sum, route) => sum + route.count, 0);
  const failed = data.http.reduce((sum, route) => sum + route.count * (route.errorRate ?? 0), 0);
  const start = cold?.p75 ?? p75("app.start");
  const speed = (
    label: string,
    value: number | null | undefined,
    note = tr("p75: three in four are faster", "p75: tres de cada cuatro tardan menos"),
  ) => (typeof value === "number" ? [{ label, value: ms(value), note }] : []);
  return [
    ...speed(cold ? tr("Cold start", "Arranque en frío") : tr("App startup", "Arranque de la app"), start),
    ...speed("LCP (web)", p75("web.lcp")),
    ...speed("INP (web)", p75("web.inp")),
    ...speed(tr("Slowest screen", "Pantalla más lenta"), slowest?.p75, slowest && `${slowest.screen || "—"}, p75`),
    ...(requests > 0
      ? [
          {
            label: tr("HTTP requests", "Peticiones HTTP"),
            value: int(requests),
            note: tr(`to ${counted(data.http.length, "route", "routes")}`, `a ${counted(data.http.length, "ruta", "rutas")}`),
          },
          {
            label: tr("Requests that failed", "Peticiones fallidas"),
            value: pct(failed / requests),
            note: tr(`about ${int(Math.round(failed))} requests`, `unas ${int(Math.round(failed))} peticiones`),
          },
        ]
      : []),
  ];
};

type TrendDay = Performance["trends"][string][number];
const trendColumns: Column<TrendDay>[] = [
  { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
  { key: "p", label: "p75", num: true, render: (r) => ms(r.p75), csvLabel: "p75 (ms)", value: (r) => r.p75 },
];

export const PerformanceTab = ({ app, days }: TabProps) => {
  const { data, error, loading, reload } = useApi<Performance>(`/api/apps/${app.id}/performance?days=${days}`);
  const trends = Object.entries(data?.trends ?? {}).filter(([, rows]) => rows.length > 0);
  const releases = useReleases(app.id, trends.length > 0 ? days : null);
  const failure = error && (
    <div className="error-box" role="alert">
      {error}{" "}
      <button type="button" onClick={reload}>
        {tr("Retry", "Reintentar")}
      </button>
    </div>
  );
  if (!data)
    return (
      failure || (
        <div className="stack">
          <section className="sec">
            <Loading rows={1} height={72} />
          </section>
          <Section title={tr("Speed per day", "Velocidad por día")}>
            <Loading rows={1} height={140} />
          </Section>
        </div>
      )
    );
  if (data.metrics.length === 0)
    return (
      <div className="stack">
        {failure}
        <Section title={tr("No performance metrics yet", "Aún no hay métricas de rendimiento")}>
          <p className="empty">
            {tr("Call", "Llama a")} <code>pulso.markAppReady()</code>
            {tr(", use", ", usa")} <code>startSpan</code>/<code>measure</code> {tr("or enable", "o activa")}{" "}
            <code>performance: {"{ instrumentFetch: true }"}</code>.
          </p>
        </Section>
      </div>
    );
  const range = lastDays(days);
  type Metric = Performance["metrics"][number];
  const metricColumns: Column<Metric>[] = [
    { key: "n", label: tr("Metric", "Métrica"), render: (m) => <code>{m.name}</code>, value: (m) => m.name },
    { key: "c", label: tr("Samples", "Muestras"), num: true, render: (m) => int(m.count), value: (m) => m.count },
    ...(["p50", "p75", "p95"] as const).map((p): Column<Metric> => ({
      key: p,
      label: p,
      num: true,
      render: (m) => ms(m[p], m.unit),
      value: (m) => m[p],
    })),
    // Units differ by metric, so they get a column of their own instead of a place in the header.
    { key: "unit", label: tr("Unit", "Unidad"), render: (m) => m.unit, value: (m) => m.unit },
  ];
  type Startup = NonNullable<Performance["startup"]>[number];
  const startupColumns: Column<Startup>[] = [
    {
      key: "t",
      label: tr("Type", "Tipo"),
      render: (r) => STARTUP_TYPE[r.type] ?? r.type,
      value: (r) => STARTUP_TYPE[r.type] ?? r.type,
    },
    ...percentileColumns<Startup>(tr("Samples", "Muestras")),
  ];
  type Screen = NonNullable<Performance["screens"]>[number];
  const screenColumns: Column<Screen>[] = [
    { key: "s", label: tr("Screen", "Pantalla"), render: (r) => r.screen || "—", value: (r) => r.screen },
    ...percentileColumns<Screen>(tr("Loads", "Cargas")),
  ];
  type Route = Performance["http"][number];
  const httpColumns: Column<Route>[] = [
    { key: "m", label: tr("Method", "Método"), render: (r) => r.method, value: (r) => r.method },
    {
      key: "p",
      label: tr("Route", "Ruta"),
      render: (r) => <code>{`${r.host}${r.path}`}</code>,
      value: (r) => `${r.host}${r.path}`,
    },
    { key: "c", label: tr("Requests", "Peticiones"), num: true, render: (r) => int(r.count), value: (r) => r.count },
    { key: "p50", label: "p50", num: true, render: (r) => ms(r.p50), csvLabel: "p50 (ms)", value: (r) => r.p50 },
    { key: "p95", label: "p95", num: true, render: (r) => ms(r.p95), csvLabel: "p95 (ms)", value: (r) => r.p95 },
    {
      key: "e",
      label: tr("Errors", "Errores"),
      num: true,
      render: (r) => pct(r.errorRate),
      csvLabel: ratioHeader(tr("Errors", "Errores")),
      value: (r) => r.errorRate,
    },
  ];
  const download = <T,>(report: string, title: string, columns: Column<T>[], rows: T[]) => (
    <CsvButton report={report} title={title} columns={columns} rows={rows} range={range} disabled={loading} />
  );
  // Every trend fills the same days, so the longest one has the axis of all.
  const dates = trends.map(([, rows]) => rows.map((r) => r.day)).reduce((a, b) => (b.length > a.length ? b : a), []);
  const p75On = trends.map(([, rows]) => new Map(rows.map((r) => [r.day, r.p75])));
  const trendLabel = (name: string) => TREND_LABEL[name] ?? name;
  const downloads = trends.map(([name, rows]) => (
    <CsvButton
      key={name}
      report={`performance-${name}`}
      title={trendLabel(name)}
      columns={trendColumns}
      rows={rows}
      range={spanOf(rows)}
      disabled={loading}
    />
  ));
  const figures = readings(data);
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      {failure}
      {figures.length > 0 && (
        <section className="sec" aria-label={tr("Summary", "Resumen")}>
          <Readings items={figures} />
        </section>
      )}
      {trends.length > 0 && (
        <Section
          title={tr("Speed per day", "Velocidad por día")}
          note={tr("p75 of each day: three in four were faster", "p75 de cada día: tres de cada cuatro tardaron menos")}
          tools={downloads.length > 1 ? <CsvMenu>{downloads}</CsvMenu> : downloads}
          table={
            <DataTable
              rows={dates}
              columns={[
                { key: "d", label: tr("Day", "Día"), render: (day) => day },
                ...trends.map(([name], i): Column<string> => ({
                  key: name,
                  label: trendLabel(name),
                  num: true,
                  render: (day) => ms(p75On[i]?.get(day)),
                })),
              ]}
            />
          }
        >
          <Recorder
            days={dates}
            releases={releases.flags}
            label={tr("Speed per day: ", "Velocidad por día: ") + trends.map(([name]) => trendLabel(name)).join(", ")}
            channels={trends.map(([name], i) => {
              const metric = data.metrics.find((m) => m.name === name);
              return {
                name: trendLabel(name),
                values: dates.map((day) => p75On[i]?.get(day) ?? null),
                format: ms,
                reading: ms(metric?.p75),
                note:
                  metric && tr(`${int(metric.count)} samples in ${days} days`, `${int(metric.count)} muestras en ${days} días`),
              };
            })}
          />
        </Section>
      )}
      <PerformanceReleasesSection app={app} days={days} metrics={data.metrics} />
      {(!!data.startup?.length || !!data.screens?.length) && (
        <div className="cols">
          {!!data.startup?.length && (
            <Section
              title={tr("Startup", "Arranque")}
              note={tr("Until the app is ready", "Hasta que la app está lista")}
              tools={download("performance-startup", tr("Startup", "Arranque"), startupColumns, data.startup)}
            >
              <DataTable rows={data.startup} columns={startupColumns} limit={10} />
            </Section>
          )}
          {!!data.screens?.length && (
            <Section
              title={tr("Screens", "Pantallas")}
              note={tr("Until each screen is ready", "Hasta que cada pantalla está lista")}
              tools={download("performance-screens", tr("Screens", "Pantallas"), screenColumns, data.screens)}
            >
              <DataTable rows={data.screens} columns={screenColumns} limit={10} />
            </Section>
          )}
        </div>
      )}
      <Section
        title={tr("HTTP requests", "Peticiones HTTP")}
        note={tr("Slowest routes first, by p95 and volume", "Primero las rutas más lentas, por p95 y volumen")}
        tools={download("performance-http", tr("HTTP requests", "Peticiones HTTP"), httpColumns, data.http)}
      >
        <DataTable rows={data.http} columns={httpColumns} limit={10} />
      </Section>
      <Section
        title={tr("Metrics", "Métricas")}
        note={tr("Every measure the app sent, most frequent first", "Todo lo que midió la app, primero lo más frecuente")}
        tools={download("performance-metrics", tr("Metrics", "Métricas"), metricColumns, data.metrics)}
      >
        <DataTable rows={data.metrics} columns={metricColumns} limit={10} />
      </Section>
      <TracesSection app={app} days={days} />
    </div>
  );
};
