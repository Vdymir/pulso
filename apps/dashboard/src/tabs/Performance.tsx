import type { TabProps } from "../AppView.tsx";
import type { Performance } from "../api.ts";
import { ChartCard, DataTable, LineChart } from "../charts.tsx";
import { int, ms, pct } from "../format.ts";
import { useApi } from "../hooks.ts";

const TREND_LABEL: Record<string, string> = { "app.start": "Arranque de la app", "web.lcp": "LCP (web)", "web.inp": "INP (web)" };

export const PerformanceTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<Performance>(`/api/apps/${app.id}/performance?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  if (data.metrics.length === 0)
    return (
      <div className="card empty">
        Sin métricas de rendimiento. Llama a <code>pulso.markAppReady()</code>, usa <code>startSpan</code>/<code>measure</code> o activa{" "}
        <code>performance: {"{ instrumentFetch: true }"}</code>.
      </div>
    );
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <section className="card">
        <div className="card-head">
          <h2>Métricas</h2>
          <span className="sub">percentiles del periodo</span>
        </div>
        <DataTable
          rows={data.metrics}
          columns={[
            { key: "n", label: "Métrica", render: (m) => m.name },
            { key: "c", label: "Muestras", num: true, render: (m) => int(m.count) },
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
            subtitle="p75 por día"
            table={{ rows, columns: [{ key: "d", label: "Día", render: (r) => r.day }, { key: "p", label: "p75", num: true, render: (r) => ms(r.p75) }] }}
          >
            <LineChart data={rows} series={[{ key: "p75", label: "p75", color: "var(--series-1)" }]} format={(v) => ms(v)} area />
          </ChartCard>
        ))}
      </div>
      <section className="card">
        <div className="card-head">
          <h2>Peticiones HTTP</h2>
          <span className="sub">rutas más lentas (p95 × volumen)</span>
        </div>
        <DataTable
          rows={data.http}
          columns={[
            { key: "m", label: "Método", render: (r) => r.method },
            { key: "p", label: "Ruta", render: (r) => <code>{`${r.host}${r.path}`}</code> },
            { key: "c", label: "Peticiones", num: true, render: (r) => int(r.count) },
            { key: "p50", label: "p50", num: true, render: (r) => ms(r.p50) },
            { key: "p95", label: "p95", num: true, render: (r) => ms(r.p95) },
            { key: "e", label: "Errores", num: true, render: (r) => pct(r.errorRate) },
          ]}
        />
      </section>
    </div>
  );
};
