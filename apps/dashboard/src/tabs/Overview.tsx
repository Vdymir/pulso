import type { TabProps } from "../AppView.tsx";
import type { Breakdown, Overview } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable, Health, LineChart, Tile } from "../charts.tsx";
import { compact, int, money, moneyCompact, pct, seconds } from "../format.ts";
import { go, useApi } from "../hooks.ts";

const breakdownColumns = (label: string) => [
  { key: "v", label, render: (r: Breakdown) => r.value },
  { key: "u", label: "Usuarios", num: true, render: (r: Breakdown) => int(r.users) },
  { key: "s", label: "Sesiones", num: true, render: (r: Breakdown) => int(r.sessions) },
  { key: "cf", label: "Crash-free", render: (r: Breakdown) => <Health value={r.crash_free} /> },
];

export const OverviewTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  const k = data.kpis;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="grid tiles">
        <Tile label="Usuarios activos" value={compact(k.activeUsers)} hint={`${int(k.newUsers)} nuevos`} />
        <Tile label="DAU / WAU / MAU" value={`${compact(k.dau)} / ${compact(k.wau)} / ${compact(k.mau)}`} hint={k.mau ? `Stickiness ${pct(k.dau / k.mau)}` : undefined} />
        <Tile label="Sesiones" value={compact(k.sessions)} hint={`Duración media ${seconds(k.avgSessionSec)}`} />
        <Tile label="Crash-free sesiones" value={<Health value={k.crashFreeSessions} />} />
        <Tile label="Crash-free usuarios" value={<Health value={k.crashFreeUsers} />} />
        <Tile label="Errores" value={compact(k.errors)} hint={`${int(k.fatalErrors)} fatales · ${int(k.openIssues)} incidencias abiertas`} />
        <Tile label="Ingresos netos" value={moneyCompact(k.netRevenue)} hint={`MRR ${money(k.mrr)}`} />
        <Tile label="ARPU" value={money(k.arpu)} hint={`${int(k.activeSubscriptions)} suscripciones`} />
        <Tile label="Feedback nuevo" value={int(k.newFeedback)} />
      </div>
      <div className="grid cols-2">
        <ChartCard
          title="Usuarios activos"
          subtitle="por día"
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: "Día", render: (r) => r.day },
              { key: "u", label: "Usuarios", num: true, render: (r) => int(r.users) },
              { key: "n", label: "Nuevos", num: true, render: (r) => int(r.newUsers) },
              { key: "s", label: "Sesiones", num: true, render: (r) => int(r.sessions) },
            ],
          }}
        >
          <LineChart
            data={data.daily}
            series={[
              { key: "users", label: "Activos", color: "var(--series-1)" },
              { key: "newUsers", label: "Nuevos", color: "var(--series-2)" },
            ]}
            format={(v) => int(v)}
          />
        </ChartCard>
        <ChartCard
          title="Ingresos"
          subtitle="netos por día (RevenueCat)"
          table={{ rows: data.daily, columns: [{ key: "d", label: "Día", render: (r) => r.day }, { key: "r", label: "Ingresos", num: true, render: (r) => money(r.revenue) }] }}
        >
          <ColumnChart data={data.daily} valueKey="revenue" label="Ingresos" format={money} />
        </ChartCard>
        <ChartCard
          title="Errores"
          subtitle="eventos por día"
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: "Día", render: (r) => r.day },
              { key: "e", label: "Errores", num: true, render: (r) => int(r.errors) },
              { key: "c", label: "Sesiones con crash", num: true, render: (r) => int(r.crashed) },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="errors" label="Errores" format={int} />
        </ChartCard>
        <ChartCard title="Sesiones" subtitle="por día" table={{ rows: data.daily, columns: [{ key: "d", label: "Día", render: (r) => r.day }, { key: "s", label: "Sesiones", num: true, render: (r) => int(r.sessions) }] }}>
          <LineChart data={data.daily} series={[{ key: "sessions", label: "Sesiones", color: "var(--series-1)" }]} format={(v) => int(v)} area />
        </ChartCard>
        <ChartCard title="Eventos más frecuentes" subtitle="track">
          <BarList
            rows={data.topEvents}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)} veces · ${int(r.users)} usuarios`}
            onClick={(r) => go(`/apps/${app.id}/eventos/${encodeURIComponent(r.name)}`)}
          />
        </ChartCard>
        <ChartCard title="Pantallas más vistas" subtitle="screen">
          <BarList
            rows={data.topScreens}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)} vistas · ${int(r.users)} usuarios`}
            onClick={(r) => go(`/apps/${app.id}/eventos/${encodeURIComponent(r.name)}`)}
          />
        </ChartCard>
        <section className="card">
          <div className="card-head">
            <h2>Plataformas</h2>
          </div>
          <DataTable rows={data.platforms} columns={breakdownColumns("Plataforma")} />
        </section>
        <section className="card">
          <div className="card-head">
            <h2>Versiones</h2>
            <span className="sub">salud de cada release</span>
          </div>
          <DataTable rows={data.versions} columns={breakdownColumns("Versión")} />
        </section>
      </div>
    </div>
  );
};
