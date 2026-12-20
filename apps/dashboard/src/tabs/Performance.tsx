import { tr } from "../locale.ts";
import type { TabProps } from "../AppView.tsx";
import type { Performance } from "../api.ts";
import { ChartCard, DataTable, LineChart } from "../charts.tsx";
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
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Metrics", "Métricas")}</h2>
          <span className="sub">{tr("percentiles for the selected period", "percentiles del periodo")}</span>
        </div>
        <DataTable
          rows={data.metrics}
          columns={[
            { key: "n", label: tr("Metric", "Métrica"), render: (m) => m.name },
            { key: "c", label: tr("Samples", "Muestras"), num: true, render: (m) => int(m.count) },
            { key: "p50", label: "p50", num: true, render: (m) => ms(m.p50, m.unit) },
            { key: "p75", label: "p75", num: true, render: (m) => ms(m.p75, m.unit) },
            { key: "p95", label: "p95", num: true, render: (m) => ms(m.p95, m.unit) },
          ]}
        />
      </section>
      <div className="grid cols-2">
        {Object.entries(data.trends).map(([name, rows]) => (
          <ChartCard
            key={name}
            title={TREND_LABEL[name] ?? name}
            subtitle={tr("daily p75", "p75 por día")}
            table={{
              rows,
              columns: [
                { key: "d", label: tr("Day", "Día"), render: (r) => r.day },
                { key: "p", label: "p75", num: true, render: (r) => ms(r.p75) },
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
              </div>
              <DataTable
                rows={data.startup}
                columns={[
                  { key: "t", label: tr("Type", "Tipo"), render: (r) => STARTUP_TYPE[r.type] ?? r.type },
                  { key: "c", label: tr("Samples", "Muestras"), num: true, render: (r) => int(r.count) },
                  { key: "p50", label: "p50", num: true, render: (r) => ms(r.p50) },
                  { key: "p75", label: "p75", num: true, render: (r) => ms(r.p75) },
                  { key: "p95", label: "p95", num: true, render: (r) => ms(r.p95) },
                ]}
              />
            </section>
          ) : null}
          {data.screens?.length ? (
            <section className="card">
              <div className="card-head">
                <h2>{tr("Screens", "Pantallas")}</h2>
                <span className="sub">{tr("time until each screen is ready", "tiempo hasta que cada pantalla está lista")}</span>
              </div>
              <DataTable
                rows={data.screens}
                columns={[
                  { key: "s", label: tr("Screen", "Pantalla"), render: (r) => r.screen || "—" },
                  { key: "c", label: tr("Loads", "Cargas"), num: true, render: (r) => int(r.count) },
                  { key: "p50", label: "p50", num: true, render: (r) => ms(r.p50) },
                  { key: "p75", label: "p75", num: true, render: (r) => ms(r.p75) },
                  { key: "p95", label: "p95", num: true, render: (r) => ms(r.p95) },
                ]}
              />
            </section>
          ) : null}
        </div>
      ) : null}
      <section className="card">
        <div className="card-head">
          <h2>{tr("HTTP requests", "Peticiones HTTP")}</h2>
          <span className="sub">{tr("slowest routes (p95 × volume)", "rutas más lentas (p95 × volumen)")}</span>
        </div>
        <DataTable
          rows={data.http}
          columns={[
            { key: "m", label: tr("Method", "Método"), render: (r) => r.method },
            { key: "p", label: tr("Route", "Ruta"), render: (r) => <code>{`${r.host}${r.path}`}</code> },
            { key: "c", label: tr("Requests", "Peticiones"), num: true, render: (r) => int(r.count) },
            { key: "p50", label: "p50", num: true, render: (r) => ms(r.p50) },
            { key: "p95", label: "p95", num: true, render: (r) => ms(r.p95) },
            { key: "e", label: tr("Errors", "Errores"), num: true, render: (r) => pct(r.errorRate) },
          ]}
        />
      </section>
      <TracesSection app={app} days={days} />
    </div>
  );
};
