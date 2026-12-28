import "./styles/decide.css";
import { type ReactNode, useMemo, useState } from "react";
import type { Module, Portfolio as PortfolioData, ReportRun } from "./api.ts";
import { attention, portfolioAttention, rankAttention } from "./attention.ts";
import { Attention } from "./attention.tsx";
import { type Column, DataTable, Health } from "./charts.tsx";
import { CsvButton, CsvMenu, CsvScope, ratioHeader, usdHeader } from "./CsvButton.tsx";
import { spanOf } from "./csv.ts";
import { compact, counted, int, money, moneyCompact, netOf } from "./format.ts";
import { type Compared, useApi, useDays, useExtra } from "./hooks.ts";
import { IncidentCenter, type IncidentPage, incidentsPath } from "./IncidentCenter.tsx";
import { tr } from "./locale.ts";
import { completeDays, daysToCompare, splitDaily } from "./period.ts";
import { RangeFilter } from "./RangeFilter.tsx";
import { Change, Loading, PageHead, Period, Readings, Section, useCompared } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { PortfolioShell } from "./shell.tsx";
import type { ReleaseHealth } from "./tabs/Releases.tsx";
import { active, addUp, type App, type Day, Metric, netChange, roundUp, Stability, uses, whole } from "./portfolio/metrics.tsx";
import { useEach } from "./portfolio/use-each.ts";
import { NewApp } from "./portfolio/NewApp.tsx";

export { roundUp } from "./portfolio/metrics.tsx";

const isPortfolio = (x: unknown): x is PortfolioData => Array.isArray((x as PortfolioData | null)?.apps);
const isPage = (x: unknown): x is IncidentPage => Array.isArray((x as IncidentPage | null)?.rows);
const isHealth = (x: unknown): x is ReleaseHealth => Array.isArray((x as ReleaseHealth | null)?.platforms);
const isRun = (x: unknown): x is ReportRun => Array.isArray((x as ReportRun | null)?.widgets);

const FIRST = 8;

const Loaded = ({ data, loading }: { data: PortfolioData; loading: boolean }) => {
  const { apps, totals } = data;
  const [all, setAll] = useState(false);
  // The days on screen, which lag behind the range while a new one loads. Everything extra follows them.
  const days = apps[0]?.daily.length ?? 0;
  const net = (a: App) => (uses(a, "revenue") ? a.netRevenue : 0);
  const ranked = [...apps].sort((a, b) => net(b) - net(a));
  const shown = all ? ranked : ranked.slice(0, FIRST);
  /** Whether any app shows what a module measures: a column nobody fills only takes room. */
  const any = (module: Module, among = apps) => among.some((a) => uses(a, module));
  const errors = any("errors");
  const rated = (a: App) => uses(a, "errors") && (uses(a, "analytics") || a.crashFreeSessions !== null);
  const incidents = useExtra(errors ? incidentsPath(days) : null, isPage);
  const longer = useExtra(`/api/portfolio?days=${daysToCompare(days)}`, isPortfolio).data;

  const key = (kind: string, a: App) => `${kind}:${a.id}:${days}`;
  const answers = useEach(
    incidents.settled
      ? [
          ...shown.filter(rated).map((a) => ({ key: key("health", a), path: `/api/apps/${a.id}/release-health?days=${days}` })),
          ...shown
            .filter((a) => uses(a, "analytics"))
            .map((a) => ({
              key: key("users", a),
              path: `/api/apps/${a.id}/reports/preview`,
              body: {
                range: { type: "absolute", ...completeDays(days) },
                filters: { platforms: [], appVersions: [] },
                widgets: [{ id: "active_users", type: "kpi", metric: "active_users" }],
              },
            })),
        ]
      : [],
  );
  const healthOf = (a: App) => {
    const answer = answers[key("health", a)];
    return isHealth(answer) ? answer : null;
  };
  const before = useMemo(() => {
    const total = longer ? netChange(addUp(longer.apps), days) : undefined;
    const byApp = new Map(
      longer?.apps.map((a) => [
        a.id,
        { net: netChange(a.daily, days), comparable: !!splitDaily(a.daily, days, active)?.comparable },
      ]),
    );
    return { total, byApp };
  }, [longer, days]);
  const usersChange = (a: App): Compared | undefined => {
    const run = answers[key("users", a)];
    if (!before.byApp.get(a.id)?.comparable || !isRun(run)) return undefined;
    const widget = run.widgets.find((w) => w.id === "active_users");
    return widget?.type === "kpi" && "value" in widget ? { now: widget.value, before: widget.previous } : undefined;
  };
  useCompared([...before.byApp.values()].some((a) => a.comparable));

  // ── What needs attention: the issues of every app, and the releases of the ones on screen
  const items = rankAttention([
    ...portfolioAttention(incidents.data?.rows ?? [], days),
    ...shown.flatMap((a) =>
      attention({ releases: healthOf(a) }, a, days).map((item) => ({
        ...item,
        id: `${a.id}-${item.id}`,
        title: `${a.name}: ${item.title}`,
      })),
    ),
  ]);
  const open = apps.reduce((sum, a) => sum + (uses(a, "errors") ? a.openIssues : 0), 0);
  const listed = items.slice(0, 5).filter((item) => item.id.startsWith("issue-")).length;
  // Only new answers can say that nothing needs attention.
  const checking =
    !incidents.settled ||
    (incidents.stale && items.length === 0) ||
    shown.some((a) => rated(a) && !(key("health", a) in answers));

  // ── Files and table: the same as always, in the order of the server
  const range = spanOf(apps[0]?.daily ?? []);
  const merged = (apps[0]?.daily ?? []).map((d, i) => ({ day: d.day, at: i }));
  /** A column for the apps that use a module: empty in the others, and gone when none does. */
  const figure = (
    module: Module,
    column: Omit<Column<App>, "render" | "value">,
    value: (a: App) => number | null,
    render: (n: number | null) => ReactNode,
  ): Column<App>[] => {
    const read = (a: App) => (uses(a, module) ? value(a) : null);
    return any(module) ? [{ ...column, render: (a) => render(read(a)), value: read }] : [];
  };
  const count = (module: Module, key: string, label: string, value: (a: App) => number) =>
    figure(module, { key, label, num: true }, value, int);
  const amount = (key: string, label: string, value: (a: App) => number | null) =>
    figure("revenue", { key, label, num: true, csvLabel: usdHeader(label) }, value, money);
  const appColumns: Column<App>[] = [
    {
      key: "name",
      label: "App",
      render: (a) => (
        <a className="go" href={`#/apps/${a.id}/overview`}>
          {a.name}
        </a>
      ),
      value: (a) => a.name,
    },
    ...count("analytics", "au", tr("Active users", "Usuarios activos"), (a) => a.activeUsers),
    ...count("analytics", "mau", "MAU", (a) => a.mau),
    ...amount("rev", tr("Net revenue", "Ingresos netos"), (a) => a.netRevenue),
    ...amount("mrr", "MRR", (a) => a.mrr),
    ...count("revenue", "subs", tr("Subscriptions", "Suscripciones"), (a) => a.activeSubscriptions),
    ...amount("arpu", "ARPU", (a) => a.arpu),
    ...figure(
      "errors",
      {
        key: "cf",
        label: tr("Crash-free sessions", "Sesiones sin fallos"),
        csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
      },
      (a) => a.crashFreeSessions,
      (n) => <Health value={n} />,
    ),
    ...count("errors", "iss", tr("Open issues", "Incidencias abiertas"), (a) => a.openIssues),
    ...count("feedback", "fb", tr("New feedback", "Feedback nuevo"), (a) => a.newFeedback),
  ];
  type Row = (typeof merged)[number];
  const perApp = (module: Module, value: (d: Day | undefined) => number, header: (name: string) => string): Column<Row>[] => [
    { key: "day", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
    ...apps
      .filter((a) => uses(a, module))
      .slice(0, FIRST)
      .map((a): Column<Row> => ({
        key: a.id,
        label: a.name,
        render: (r) => value(a.daily[r.at]),
        csvLabel: header(a.name),
        value: (r) => value(a.daily[r.at]),
      })),
  ];
  const file = { range, disabled: loading };

  const most = (module: Module, value: (d: Day) => number) =>
    roundUp(Math.max(0, ...shown.filter((a) => uses(a, module)).flatMap((a) => a.daily.map(value))));
  const usersMax = most("analytics", (d) => d.users);
  const netMax = most("revenue", netOf);
  // An app leaves a gap where another one has a figure, so that the columns stay aligned.
  const columns = { users: any("analytics", shown), revenue: any("revenue", shown), stability: shown.some(rated) };
  const scale = [
    columns.users && tr(`${int(usersMax)} users`, `${int(usersMax)} usuarios`),
    columns.revenue && whole(netMax),
  ].filter(Boolean);
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <Attention
        items={items}
        pending={checking}
        incomplete={incidents.failed || shown.some((a) => rated(a) && answers[key("health", a)] === null)}
        note={
          listed > 0 &&
          tr(
            `${int(listed)} of ${counted(open, "open issue", "open issues")}`,
            `${int(listed)} de ${counted(open, "incidencia abierta", "incidencias abiertas")}`,
          )
        }
        tools={
          errors && (
            <button
              type="button"
              onClick={() => {
                const section = document.getElementById("incidents");
                section?.scrollIntoView({ block: "start" });
                section?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
              }}
            >
              {tr("See all incidents", "Ver todas las incidencias")}
            </button>
          )
        }
      />

      {(any("analytics") || any("revenue")) && (
        <Section
          className="lead-fit"
          title={tr("All apps", "Todas las apps")}
          note={
            apps.length > 1 && any("analytics")
              ? tr(
                  `${apps.length} apps, with their active users added up`,
                  `${apps.length} apps, con sus usuarios activos sumados`,
                )
              : counted(apps.length, "app", "apps")
          }
        >
          <Readings
            lead
            items={[
              ...(any("revenue")
                ? [
                    {
                      label: tr("Net revenue", "Ingresos netos"),
                      value: money(totals.netRevenue),
                      change: before.total && <Change now={before.total.now} before={before.total.before} days={days} />,
                      note: before.total ? (
                        <span aria-hidden="true">
                          {tr(`on the ${days} days before`, `respecto a los ${days} días anteriores`)}
                        </span>
                      ) : (
                        tr(`in ${days} days`, `en ${days} días`)
                      ),
                    },
                    { label: tr("MRR now", "MRR ahora"), value: moneyCompact(totals.mrr) },
                  ]
                : []),
              ...(any("analytics")
                ? [
                    {
                      label: tr(`Active users in ${days} days`, `Usuarios activos en ${days} días`),
                      value: compact(totals.activeUsers),
                    },
                  ]
                : []),
              ...(any("revenue")
                ? [
                    {
                      label: tr("Active subscriptions now", "Suscripciones activas ahora"),
                      value: compact(totals.activeSubscriptions),
                    },
                  ]
                : []),
            ]}
          />
        </Section>
      )}

      <CsvScope value="portfolio">
        <Section
          title={tr("By app", "Por app")}
          table={<DataTable rows={ranked} columns={appColumns} />}
          tools={
            <CsvMenu>
              <CsvButton report="apps" title="Apps" columns={appColumns} rows={apps} {...file} />
              {any("revenue") && (
                <CsvButton
                  report="revenue-by-app"
                  title={tr("Net revenue by app", "Ingresos netos por app")}
                  columns={perApp("revenue", (d) => (d ? netOf(d) : 0), usdHeader)}
                  rows={merged}
                  {...file}
                />
              )}
              {any("analytics") && (
                <CsvButton
                  report="users-by-app"
                  title={tr("Active users by app", "Usuarios activos por app")}
                  columns={perApp(
                    "analytics",
                    (d) => d?.users ?? 0,
                    (name) => name,
                  )}
                  rows={merged}
                  {...file}
                />
              )}
            </CsvMenu>
          }
        >
          <ul className="apps" data-metrics={Number(columns.users) + Number(columns.revenue)}>
            {shown.map((a) => {
              const users = usersChange(a);
              const revenue = before.byApp.get(a.id)?.net;
              return (
                <li key={a.id}>
                  <div className="app-name">
                    <a className="go" href={`#/apps/${a.id}/overview`}>
                      {a.name}
                    </a>
                    {uses(a, "errors") && (
                      <span className="sub">
                        {counted(a.openIssues, tr("open issue", "incidencia abierta"), tr("open issues", "incidencias abiertas"))}
                      </span>
                    )}
                    {uses(a, "feedback") && (
                      <span className="sub">
                        {tr(`${int(a.newFeedback)} new feedback`, `${int(a.newFeedback)} de feedback nuevo`)}
                      </span>
                    )}
                  </div>
                  {!uses(a, "analytics") ? (
                    columns.users && <div className="app-gap" />
                  ) : (
                    <Metric
                      name={tr("Active users", "Usuarios activos")}
                      app={a.name}
                      reading={compact(a.activeUsers)}
                      change={users && <Change now={users.now} before={users.before} days={days} />}
                      daily={a.daily}
                      value={(d) => d.users}
                      max={usersMax}
                      format={int}
                    />
                  )}
                  {!uses(a, "revenue") ? (
                    columns.revenue && <div className="app-gap" />
                  ) : (
                    <Metric
                      name={tr("Net revenue", "Ingresos netos")}
                      app={a.name}
                      reading={moneyCompact(a.netRevenue)}
                      change={revenue && <Change now={revenue.now} before={revenue.before} days={days} />}
                      daily={a.daily}
                      value={netOf}
                      max={netMax}
                      format={money}
                      bars
                    />
                  )}
                  {rated(a) && <Stability app={a} health={healthOf(a)} days={days} />}
                </li>
              );
            })}
          </ul>
          {ranked.length > shown.length && (
            <button type="button" className="more" onClick={() => setAll(true)}>
              {tr(`Show all ${ranked.length}`, `Ver las ${ranked.length}`)}
            </button>
          )}
          {scale.length > 0 && (
            <p className="sub apps-scale">
              {tr(
                `Traces share one scale, so the same height means the same amount in every app: up to ${scale.join(" and ")} a day.`,
                `Los trazos comparten escala: la misma altura es la misma cantidad en todas las apps, hasta ${scale.join(" y ")} al día.`,
              )}
            </p>
          )}
        </Section>
      </CsvScope>

      {errors && <IncidentCenter key={days} id="incidents" days={days} first={incidents} />}
    </div>
  );
};

export const Portfolio = () => {
  const { canCreateApps } = useAccess();
  const [days, setDays] = useDays();
  const { data, error, loading, reload } = useApi<PortfolioData>(`/api/portfolio?days=${days}`);
  return (
    <PortfolioShell current="portfolio" apps={data?.apps ?? null}>
      <PageHead title={tr("Portfolio", "Portafolio")}>
        <Period days={days} />
        <RangeFilter days={days} onChange={setDays} />
        {canCreateApps && <NewApp onCreated={reload} />}
      </PageHead>
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!data && !error && (
        <>
          <Section title={tr("Needs attention", "Requiere atención")}>
            <Loading height={63} />
          </Section>
          <Section title={tr("All apps", "Todas las apps")}>
            <Loading rows={1} height={82} />
          </Section>
          <Section title={tr("By app", "Por app")}>
            <Loading rows={3} height={86} />
          </Section>
        </>
      )}
      {data && data.apps.length === 0 && (
        <Section title={canCreateApps ? tr("Add your first app", "Añade tu primera app") : tr("No apps yet", "Aún no hay apps")}>
          <p className="empty">
            {canCreateApps
              ? tr(
                  "Select “New app” to get a public key for the SDK. Its usage, errors and revenue will appear here.",
                  "Pulsa «Nueva app» para obtener la clave pública del SDK. Aquí verás su uso, sus errores y sus ingresos.",
                )
              : tr(
                  "You do not have access to any app yet. Ask an admin to add you to one.",
                  "Aún no tienes acceso a ninguna app. Pide a un administrador que te dé acceso.",
                )}
          </p>
        </Section>
      )}
      {data && data.apps.length > 0 && <Loaded data={data} loading={loading} />}
    </PortfolioShell>
  );
};
