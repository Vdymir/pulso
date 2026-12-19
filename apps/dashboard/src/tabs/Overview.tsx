import { tr } from "../locale.ts";
import type { TabProps } from "../AppView.tsx";
import type { Breakdown, Overview } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable, Health, LineChart, Tile } from "../charts.tsx";
import { compact, int, money, moneyCompact, pct, seconds } from "../format.ts";
import { go, useApi } from "../hooks.ts";

const breakdownColumns = (label: string) => [
  { key: "v", label, render: (r: Breakdown) => r.value },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r: Breakdown) => int(r.users) },
  { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (r: Breakdown) => int(r.sessions) },
  { key: "cf", label: "Crash-free", render: (r: Breakdown) => <Health value={r.crash_free} /> },
];

export const OverviewTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const k = data.kpis;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="grid tiles">
        <Tile
          label={tr("Active users", "Usuarios activos")}
          value={compact(k.activeUsers)}
          hint={`${int(k.newUsers)}${tr(" new", " nuevos")}`}
        />
        <Tile
          label="DAU / WAU / MAU"
          value={`${compact(k.dau)} / ${compact(k.wau)} / ${compact(k.mau)}`}
          hint={k.mau ? `Stickiness ${pct(k.dau / k.mau)}` : undefined}
        />
        <Tile
          label={tr("Sessions", "Sesiones")}
          value={compact(k.sessions)}
          hint={`${tr("Average duration ", "Duración media ")}${seconds(k.avgSessionSec)}`}
        />
        <Tile label={tr("Crash-free sessions", "Crash-free sesiones")} value={<Health value={k.crashFreeSessions} />} />
        <Tile label={tr("Crash-free users", "Crash-free usuarios")} value={<Health value={k.crashFreeUsers} />} />
        <Tile
          label={tr("Errors", "Errores")}
          value={compact(k.errors)}
          hint={`${int(k.fatalErrors)}${tr(" fatal · ", " fatales · ")}${int(k.openIssues)}${tr(" open issues", " incidencias abiertas")}`}
        />
        <Tile label={tr("Net revenue", "Ingresos netos")} value={moneyCompact(k.netRevenue)} hint={`MRR ${money(k.mrr)}`} />
        <Tile
          label="ARPU"
          value={money(k.arpu)}
          hint={`${int(k.activeSubscriptions)}${tr(" subscriptions", " suscripciones")}`}
        />
        <Tile label={tr("New feedback", "Feedback nuevo")} value={int(k.newFeedback)} />
      </div>
      <div className="grid cols-2">
        <ChartCard
          title={tr("Active users", "Usuarios activos")}
          subtitle={tr("per day", "por día")}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day },
              { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
              { key: "n", label: tr("New", "Nuevos"), num: true, render: (r) => int(r.newUsers) },
              { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (r) => int(r.sessions) },
            ],
          }}
        >
          <LineChart
            data={data.daily}
            series={[
              { key: "users", label: tr("Active", "Activos"), color: "var(--series-1)" },
              { key: "newUsers", label: tr("New", "Nuevos"), color: "var(--series-2)" },
            ]}
            format={(v) => int(v)}
          />
        </ChartCard>
        <ChartCard
          title={tr("Revenue", "Ingresos")}
          subtitle={tr("daily net revenue (RevenueCat)", "netos por día (RevenueCat)")}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day },
              { key: "r", label: tr("Revenue", "Ingresos"), num: true, render: (r) => money(r.revenue) },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="revenue" label={tr("Revenue", "Ingresos")} format={money} />
        </ChartCard>
        <ChartCard
          title={tr("Errors", "Errores")}
          subtitle={tr("events per day", "eventos por día")}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day },
              { key: "e", label: tr("Errors", "Errores"), num: true, render: (r) => int(r.errors) },
              { key: "c", label: tr("Sessions with crashes", "Sesiones con crash"), num: true, render: (r) => int(r.crashed) },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="errors" label={tr("Errors", "Errores")} format={int} />
        </ChartCard>
        <ChartCard
          title={tr("Sessions", "Sesiones")}
          subtitle={tr("per day", "por día")}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day },
              { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (r) => int(r.sessions) },
            ],
          }}
        >
          <LineChart
            data={data.daily}
            series={[{ key: "sessions", label: tr("Sessions", "Sesiones"), color: "var(--series-1)" }]}
            format={(v) => int(v)}
            area
          />
        </ChartCard>
        <ChartCard title={tr("Top events", "Eventos más frecuentes")} subtitle="track">
          <BarList
            rows={data.topEvents}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)}${tr(" occurrences · ", " veces · ")}${int(r.users)}${tr(" users", " usuarios")}`}
            onClick={(r) => go(`/apps/${app.id}/events/${encodeURIComponent(r.name)}`)}
          />
        </ChartCard>
        <ChartCard title={tr("Most viewed screens", "Pantallas más vistas")} subtitle="screen">
          <BarList
            rows={data.topScreens}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)}${tr(" views · ", " vistas · ")}${int(r.users)}${tr(" users", " usuarios")}`}
            onClick={(r) => go(`/apps/${app.id}/events/${encodeURIComponent(r.name)}`)}
          />
        </ChartCard>
        <section className="card">
          <div className="card-head">
            <h2>{tr("Platforms", "Plataformas")}</h2>
          </div>
          <DataTable rows={data.platforms} columns={breakdownColumns(tr("Platform", "Plataforma"))} />
        </section>
        <section className="card">
          <div className="card-head">
            <h2>{tr("Versions", "Versiones")}</h2>
            <span className="sub">{tr("release health", "salud de cada release")}</span>
          </div>
          <DataTable rows={data.versions} columns={breakdownColumns(tr("Version", "Versión"))} />
        </section>
      </div>
    </div>
  );
};
