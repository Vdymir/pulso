import "./metrics.css";
import { MetricList } from "./MetricList.tsx";
import { decimal, tr } from "../locale.ts";
import type { TabProps } from "../AppView.tsx";
import type { Breakdown, Overview } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable, Health, LineChart, Tile } from "../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { compact, int, money, moneyCompact, pct, seconds } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { Coverage, CoverageLine, Definitions } from "../definitions.tsx";

// Same thresholds as <Health> in charts.tsx (≥ 99.5 % healthy, ≥ 98 % needs attention): context only.
const healthScale = tr(
  `Critical below 98% · healthy at ${decimal(99.5, 1)}% or higher`,
  `Crítico por debajo del 98 % · saludable desde el ${decimal(99.5, 1)} %`,
);

const breakdownColumns = (label: string) => [
  { key: "v", label, render: (r: Breakdown) => r.value, value: (r: Breakdown) => r.value },
  {
    key: "u",
    label: tr("Users", "Usuarios"),
    num: true,
    render: (r: Breakdown) => int(r.users),
    value: (r: Breakdown) => r.users,
  },
  {
    key: "s",
    label: tr("Sessions", "Sesiones"),
    num: true,
    render: (r: Breakdown) => int(r.sessions),
    value: (r: Breakdown) => r.sessions,
  },
  {
    key: "cf",
    label: tr("Crash-free sessions", "Sesiones sin fallos"),
    csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
    value: (r: Breakdown) => r.crash_free,
    render: (r: Breakdown) => <Health value={r.crash_free} />,
  },
];

export const OverviewTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const k = data.kpis;
  const range = spanOf(data.daily);
  const platforms = breakdownColumns(tr("Platform", "Plataforma"));
  const versions = breakdownColumns(tr("Version", "Versión"));
  const named = (label: string) => [
    {
      key: "n",
      label,
      render: (r: Overview["topEvents"][number]) => r.name,
      value: (r: Overview["topEvents"][number]) => r.name,
    },
    {
      key: "c",
      label: tr("Count", "Veces"),
      render: (r: Overview["topEvents"][number]) => int(r.count),
      value: (r: Overview["topEvents"][number]) => r.count,
    },
    {
      key: "u",
      label: tr("Users", "Usuarios"),
      render: (r: Overview["topEvents"][number]) => int(r.users),
      value: (r: Overview["topEvents"][number]) => r.users,
    },
  ];
  return (
    <div className={`stack metrics${loading ? " loading" : ""}`}>
      <section className="metrics-kpis" aria-label={tr("Summary", "Resumen")}>
        <Tile
          label={tr("Active users", "Usuarios activos")}
          value={compact(k.activeUsers)}
          hint={`${int(k.newUsers)}${tr(" new", " nuevos")}`}
        />
        <Tile label={tr("Net revenue", "Ingresos netos")} value={moneyCompact(k.netRevenue)} hint={`MRR ${money(k.mrr)}`} />
        <Tile
          label={tr("Crash-free sessions", "Sesiones sin fallos")}
          value={<Health value={k.crashFreeSessions} />}
          hint={healthScale}
        />
        <Tile
          label={tr("Errors", "Errores")}
          value={compact(k.errors)}
          hint={`${int(k.fatalErrors)}${tr(" fatal · ", " fatales · ")}${int(k.openIssues)}${tr(" open issues", " incidencias abiertas")}`}
        />
      </section>
      <div className="metrics-lead">
        <ChartCard
          title={tr("Active users", "Usuarios activos")}
          subtitle={tr("per day", "por día")}
          csv={{ report: "active-users", range }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
              { key: "n", label: tr("New", "Nuevos"), num: true, render: (r) => int(r.newUsers), value: (r) => r.newUsers },
              {
                key: "s",
                label: tr("Sessions", "Sesiones"),
                num: true,
                render: (r) => int(r.sessions),
                value: (r) => r.sessions,
              },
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
            height={338}
          />
        </ChartCard>
        <section className="card">
          <div className="card-head">
            <h2>{tr("More indicators", "Más indicadores")}</h2>
          </div>
          <MetricList
            items={[
              { label: tr("Daily active users (DAU)", "Usuarios activos al día (DAU)"), value: compact(k.dau) },
              { label: tr("Weekly active users (WAU)", "Usuarios activos a la semana (WAU)"), value: compact(k.wau) },
              { label: tr("Monthly active users (MAU)", "Usuarios activos al mes (MAU)"), value: compact(k.mau) },
              {
                label: tr("Stickiness (DAU / MAU)", "Recurrencia (DAU / MAU)"),
                value: k.mau ? pct(k.dau / k.mau) : "—",
                hint: tr("Share of monthly users who come back each day", "Parte de los usuarios del mes que vuelven cada día"),
              },
              {
                label: tr("Sessions", "Sesiones"),
                value: compact(k.sessions),
                hint: `${tr("Average duration ", "Duración media ")}${seconds(k.avgSessionSec)}`,
              },
              {
                label: tr("Crash-free users", "Usuarios sin fallos"),
                value: <Health value={k.crashFreeUsers} />,
                hint: tr("Same health scale as sessions", "Misma escala de salud que las sesiones"),
              },
              {
                label: "ARPU",
                value: money(k.arpu),
                hint: `${int(k.activeSubscriptions)}${tr(" subscriptions", " suscripciones")}`,
              },
              { label: tr("New feedback", "Feedback nuevo"), value: int(k.newFeedback) },
            ]}
          />
        </section>
      </div>
      <div className="grid cols-2">
        <ChartCard
          title={tr("Revenue", "Ingresos")}
          subtitle={tr("daily net revenue (RevenueCat)", "netos por día (RevenueCat)")}
          csv={{ report: "revenue", range }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              {
                key: "r",
                label: tr("Revenue", "Ingresos"),
                num: true,
                render: (r) => money(r.revenue),
                csvLabel: usdHeader(tr("Revenue", "Ingresos")),
                value: (r) => r.revenue,
              },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="revenue" label={tr("Revenue", "Ingresos")} format={money} />
        </ChartCard>
        <ChartCard
          title={tr("Errors", "Errores")}
          subtitle={tr("events per day", "eventos por día")}
          csv={{ report: "errors", range }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              { key: "e", label: tr("Errors", "Errores"), num: true, render: (r) => int(r.errors), value: (r) => r.errors },
              {
                key: "c",
                label: tr("Sessions with crashes", "Sesiones con fallos"),
                num: true,
                render: (r) => int(r.crashed),
                value: (r) => r.crashed,
              },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="errors" label={tr("Errors", "Errores")} format={int} />
        </ChartCard>
        <ChartCard
          title={tr("Sessions", "Sesiones")}
          subtitle={tr("per day", "por día")}
          csv={{ report: "sessions", range }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              {
                key: "s",
                label: tr("Sessions", "Sesiones"),
                num: true,
                render: (r) => int(r.sessions),
                value: (r) => r.sessions,
              },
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
        <ChartCard
          title={tr("Top events", "Eventos más frecuentes")}
          subtitle="track"
          actions={
            <CsvButton
              report="top-events"
              title={tr("Top events", "Eventos más frecuentes")}
              columns={named(tr("Event", "Evento"))}
              rows={data.topEvents}
              range={range}
            />
          }
        >
          <BarList
            rows={data.topEvents}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)}${tr(" occurrences · ", " veces · ")}${int(r.users)}${tr(" users", " usuarios")}`}
            onClick={(r) => go(`/apps/${app.id}/events/${encodeURIComponent(r.name)}`)}
          />
        </ChartCard>
        <ChartCard
          title={tr("Most viewed screens", "Pantallas más vistas")}
          subtitle="screen"
          actions={
            <CsvButton
              report="top-screens"
              title={tr("Most viewed screens", "Pantallas más vistas")}
              columns={named(tr("Screen", "Pantalla"))}
              rows={data.topScreens}
              range={range}
            />
          }
        >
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
            <span className="spacer" />
            <CsvButton
              report="platforms"
              title={tr("Platforms", "Plataformas")}
              columns={platforms}
              rows={data.platforms}
              range={range}
            />
          </div>
          <DataTable rows={data.platforms} columns={platforms} />
        </section>
        <section className="card">
          <div className="card-head">
            <h2>{tr("Versions", "Versiones")}</h2>
            <span className="sub">{tr("release health", "salud de cada versión")}</span>
            <span className="spacer" />
            <CsvButton
              report="versions"
              title={tr("Versions", "Versiones")}
              columns={versions}
              rows={data.versions}
              range={range}
            />
          </div>
          <DataTable rows={data.versions} columns={versions} />
        </section>
      </div>
      <Definitions metrics={["activeUsers", "newUsers", "dauWauMau", "sessions", "netRevenue", "mrr", "arpu"]}>
        {data.coverage && (
          <Coverage>
            <CoverageLine
              label={tr("Sessions attributed to a user", "Sesiones atribuidas a un usuario")}
              part={data.coverage.sessionsWithUser}
              total={data.coverage.sessions}
            />
            <CoverageLine
              label={tr("Active users with a user ID (not anonymous)", "Usuarios activos con ID de usuario (no anónimos)")}
              part={data.coverage.identifiedUsers}
              total={data.coverage.users}
            />
            <CoverageLine
              label={tr("Events attributed to a user", "Eventos atribuidos a un usuario")}
              part={data.coverage.eventsWithUser}
              total={data.coverage.events}
            />
            <CoverageLine
              label={tr("Purchases matched to app usage", "Compras asociadas al uso de la app")}
              part={data.coverage.linkedRevenueEvents}
              total={data.coverage.revenueEvents}
            />
          </Coverage>
        )}
      </Definitions>
    </div>
  );
};
