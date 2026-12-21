import { tr } from "../locale.ts";
import type { TabProps } from "../AppView.tsx";
import type { Performance } from "../api.ts";
import { ChartCard, type Column, DataTable, LineChart } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { lastDays, spanOf } from "../csv.ts";
import { int, ms, pct } from "../format.ts";
import { useApi } from "../hooks.ts";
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

export const PerformanceTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<Performance>(`/api/apps/${app.id}/performance?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  if (data.metrics.length === 0)
    return (
      <div className="card empty">
        {tr("No performance metrics yet. Call", "Sin métricas de rendimiento. Llama a")} <code>pulso.markAppReady()</code>
        {tr(", use", ", usa")} <code>startSpan</code>/<code>measure</code> {tr("or enable", "o activa")}{" "}
        <code>performance: {"{ instrumentFetch: true }"}</code>.
      </div>
    );
  const range = lastDays(days);
  type Metric = Performance["metrics"][number];
  const metricColumns: Column<Metric>[] = [
    { key: "n", label: tr("Metric", "Métrica"), render: (m) => m.name, value: (m) => m.name },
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
    <>
      <span className="spacer" />
      <CsvButton report={report} title={title} columns={columns} rows={rows} range={range} disabled={loading} />
    </>
  );
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Metrics", "Métricas")}</h2>
          <span className="sub">{tr("percentiles for the selected period", "percentiles del periodo")}</span>
          {download("performance-metrics", tr("Metrics", "Métricas"), metricColumns, data.metrics)}
        </div>
        <DataTable rows={data.metrics} columns={metricColumns} />
      </section>
      <div className="grid cols-2">
        {Object.entries(data.trends).map(([name, rows]) => (
          <ChartCard
            key={name}
            title={TREND_LABEL[name] ?? name}
            subtitle={tr("daily p75", "p75 por día")}
            csv={{ report: `performance-${name}`, range: spanOf(rows), disabled: loading }}
            table={{
              rows,
              columns: [
                { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
                { key: "p", label: "p75", num: true, render: (r) => ms(r.p75), csvLabel: "p75 (ms)", value: (r) => r.p75 },
              ],
            }}
          >
            <LineChart data={rows} series={[{ key: "p75", label: "p75", color: "var(--series-1)" }]} format={(v) => ms(v)} area />
          </ChartCard>
        ))}
      </div>
      {data.startup?.length || data.screens?.length ? (
        <div className="grid cols-2">
          {data.startup?.length ? (
            <section className="card">
              <div className="card-head">
                <h2>{tr("Startup", "Arranque")}</h2>
                <span className="sub">{tr("app.start by start type", "app.start por tipo de arranque")}</span>
                {download("performance-startup", tr("Startup", "Arranque"), startupColumns, data.startup)}
              </div>
              <DataTable rows={data.startup} columns={startupColumns} />
            </section>
          ) : null}
          {data.screens?.length ? (
            <section className="card">
              <div className="card-head">
                <h2>{tr("Screens", "Pantallas")}</h2>
                <span className="sub">{tr("time until each screen is ready", "tiempo hasta que cada pantalla está lista")}</span>
                {download("performance-screens", tr("Screens", "Pantallas"), screenColumns, data.screens)}
              </div>
              <DataTable rows={data.screens} columns={screenColumns} />
            </section>
          ) : null}
        </div>
      ) : null}
      <section className="card">
        <div className="card-head">
          <h2>{tr("HTTP requests", "Peticiones HTTP")}</h2>
          <span className="sub">{tr("slowest routes (p95 × volume)", "rutas más lentas (p95 × volumen)")}</span>
          {download("performance-http", tr("HTTP requests", "Peticiones HTTP"), httpColumns, data.http)}
        </div>
        <DataTable rows={data.http} columns={httpColumns} />
      </section>
      <TracesSection app={app} days={days} />
    </div>
  );
};
