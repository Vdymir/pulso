import "./metrics.css";
import type { AlertsState, Issue, ModuleState, Overview, PayerAlert, Revenue } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { attention, latestReleases } from "../attention.ts";
import { Attention } from "../attention.tsx";
import { CsvButton, CsvMenu, usdHeader } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { compact, counted, int, money, moneyCompact, netOf, pct, seconds } from "../format.ts";
import { useApi, useExtra, usePrevious, useReleases } from "../hooks.ts";
import { tr } from "../locale.ts";
import { MODULES, modulesOf } from "../modules.ts";
import { type Channel, crashFreeDomain, Recorder, RecorderTable } from "../recorder.tsx";
import { Change, Facts, Loading, Section, useCompared, useSectionCounts } from "../section.tsx";
import { type Day, dayColumn, dayCount } from "./overview/columns.tsx";
import { MoreReadings } from "./overview/MoreReadings.tsx";
import { NewApp } from "./overview/NewApp.tsx";
import { Tables } from "./overview/Tables.tsx";

const isList = <T,>(x: unknown): x is T[] => Array.isArray(x);
const isRevenue = (x: unknown): x is Revenue => typeof (x as Revenue | null)?.kpis === "object";
const isAlerts = (x: unknown): x is AlertsState => Array.isArray((x as AlertsState | null)?.rules);
const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);

const isState = (x: unknown): x is ModuleState => typeof (x as ModuleState | null)?.lastData === "object";

/** Nothing at all in the period: no usage, errors, events or purchases. */
const isEmpty = (o: Overview) =>
  !o.kpis.mau &&
  !o.kpis.activeSubscriptions &&
  o.topEvents.length === 0 &&
  o.topScreens.length === 0 &&
  o.daily.every((d) => !d.users && !d.sessions && !d.errors && !d.revenue && !d.refunds);

// ───────── Screen ─────────

export const OverviewTab = ({ app, days }: TabProps) => {
  const { data, error, loading, reload } = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  const empty = !!data && isEmpty(data);
  // A quiet range is not a new app: look at the whole year before showing how to install the SDK.
  const year = useExtra(empty ? `/api/apps/${app.id}/overview?days=365` : null, isOverview);
  // These figures say nothing about performance or feedback, so an app with only those is not new either.
  const state = useExtra(empty ? `/api/apps/${app.id}/modules` : null, isState);
  const gotData = Object.values(state.data?.lastData ?? {}).some((at) => at !== null);
  // Flags are read and send nothing, so an app with only flags has no first event to wait for.
  const waits = modulesOf(app).some((module) => module !== "flags");
  const isNew = empty && waits && !gotData && (year.data ? isEmpty(year.data) : false);

  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data || (empty && !(year.settled && state.settled)))
    return (
      <>
        <Section title={tr("Needs attention", "Requiere atención")}>
          <Loading height={63} />
        </Section>
        <Section title={tr("Vital signs", "Constantes vitales")}>
          <Loading rows={5} height={88} />
        </Section>
      </>
    );
  if (isNew) return <NewApp app={app} reload={reload} />;
  return <Loaded app={app} data={data} loading={loading} />;
};

const Loaded = ({ app, data, loading }: { app: TabProps["app"]; data: Overview; loading: boolean }) => {
  const k = data.kpis;
  const base = `/api/apps/${app.id}`;
  const modules = modulesOf(app);
  const [errors, analytics, purchases] = (["errors", "analytics", "revenue"] as const).map((m) => modules.includes(m));
  // The days on screen, which lag behind the range while a new one loads. Everything extra follows them.
  const days = data.daily.length;
  const releases = useReleases(app.id, days);
  const previous = usePrevious(app.id, days);
  const issues = useExtra(errors ? `${base}/issues?days=${days}` : null, isList<Issue>);
  const payers = useExtra(errors && purchases ? `${base}/payer-alerts?days=${days}` : null, isList<PayerAlert>);
  const first = releases.settled && issues.settled && payers.settled;
  const revenue = useExtra(first && purchases ? `${base}/revenue?days=${days}` : null, isRevenue);
  const alerts = useExtra(first ? `${base}/alerts` : null, isAlerts);
  const sources = [releases, issues, payers, revenue, alerts];
  useCompared(Object.keys(previous?.change ?? {}).length > 0);

  useSectionCounts({
    errors: {
      n: k.openIssues ?? 0,
      label: counted(k.openIssues, tr("open issue", "incidencia abierta"), tr("open issues", "incidencias abiertas")),
    },
    feedback: { n: k.newFeedback ?? 0, label: tr(`${int(k.newFeedback)} new`, `${int(k.newFeedback)} sin leer`) },
  });

  const range = spanOf(data.daily);
  const latest = releases.data ? latestReleases(releases.data) : [];
  const versions = new Set(latest.map((l) => l.release.version));
  const only = latest[0]?.release;
  const latestSessions = latest.reduce((sum, l) => sum + l.release.sessions, 0);
  const latestCrashed = latest.reduce((sum, l) => sum + l.release.crashedSessions, 0);
  const before = <T,>(pick: (day: Day) => T) => previous?.before.map((day) => (day ? pick(day) : null));
  const crashFree = (d: Day) => (d.sessions > 0 ? 1 - d.crashed / d.sessions : null);
  const change = previous?.change;
  const hasRevenue =
    purchases && (!!k.netRevenue || !!k.mrr || !!k.activeSubscriptions || data.daily.some((d) => d.revenue !== 0 || !!d.refunds));
  // Errors alone send no sessions unless the app asks for them, and without sessions there is no rate.
  const stability = errors && (analytics || k.sessions > 0);
  const link = (section: string) => `#/apps/${app.id}/${section}`;

  const usageChannels: Channel[] = [
    {
      name: tr("Active users", "Usuarios activos"),
      href: link("users"),
      values: data.daily.map((d) => d.users),
      before: before((d) => d.users),
      format: int,
      reading: compact(k.activeUsers),
      change: <Change {...pair(change?.active_users)} days={days} />,
      note: tr(`${int(k.newUsers)} new`, `${int(k.newUsers)} nuevos`),
    },
    {
      name: tr("Sessions", "Sesiones"),
      href: link("users"),
      values: data.daily.map((d) => d.sessions),
      before: before((d) => d.sessions),
      format: int,
      reading: compact(k.sessions),
      change: <Change {...pair(change?.sessions)} days={days} />,
      note: tr(`${seconds(k.avgSessionSec)} on average`, `${seconds(k.avgSessionSec)} de media`),
    },
  ];
  const stabilityChannels: Channel[] = [
    {
      name: tr("Crash-free sessions", "Sesiones sin fallos"),
      href: link("releases"),
      values: data.daily.map(crashFree),
      before: before(crashFree),
      domain: crashFreeDomain(data.daily.map(crashFree), before(crashFree)),
      format: pct,
      reading: pct(k.crashFreeSessions),
      change: <Change {...pair(change?.crash_free_sessions)} days={days} unit="points" worse="down" />,
      note:
        only && versions.size === 1
          ? tr(
              `${pct(1 - latestCrashed / latestSessions)} on ${only.version}, the latest release`,
              `${pct(1 - latestCrashed / latestSessions)} en la ${only.version}, la última`,
            )
          : undefined,
    },
  ];
  const errorChannels: Channel[] = [
    {
      name: tr("Errors", "Errores"),
      href: link("errors"),
      kind: "bars",
      values: data.daily.map((d) => d.errors),
      before: before((d) => d.errors),
      format: int,
      reading: compact(k.errors),
      change: <Change {...pair(change?.errors)} days={days} worse="up" />,
      note: `${counted(k.fatalErrors, tr("crash", "cierre"), tr("crashes", "cierres"))}, ${counted(k.openIssues, tr("open issue", "incidencia abierta"), tr("open issues", "incidencias abiertas"))}`,
    },
  ];
  const channels = [
    ...(analytics ? usageChannels : []),
    ...(stability ? stabilityChannels : []),
    ...(errors ? errorChannels : []),
    ...(hasRevenue
      ? [
          {
            name: tr("Net revenue", "Ingresos netos"),
            href: link("revenue"),
            kind: "bars" as const,
            values: data.daily.map(netOf),
            before: before(netOf),
            format: money,
            reading: moneyCompact(k.netRevenue),
            change: <Change {...pair(change?.net_revenue)} days={days} />,
            note: `MRR ${money(k.mrr)}`,
          },
        ]
      : []),
  ];
  const dates = data.daily.map((d) => d.day);
  const needs = attention(
    {
      issues: issues.data,
      payers: purchases ? payers.data : "unused",
      releases: errors ? releases.data : null,
      revenue: revenue.data?.kpis,
      alerts: alerts.data?.rules,
    },
    app,
    days,
  );

  const dailyFile = { rows: data.daily, range };

  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <Attention
        items={needs}
        // Only new answers can say that nothing needs attention.
        pending={sources.some((s) => !s.settled || (s.stale && needs.length === 0)) || !first}
        incomplete={sources.some((s) => s.failed)}
        tools={errors && <a href={link("errors")}>{tr("See all issues", "Ver todas las incidencias")}</a>}
      />

      {channels.length > 0 ? (
        <Section
          title={tr("Vital signs", "Constantes vitales")}
          table={<RecorderTable days={dates} channels={channels} />}
          tools={
            <CsvMenu>
              {analytics && (
                <>
                  <CsvButton
                    report="active-users"
                    title={tr("Active users", "Usuarios activos")}
                    columns={[
                      dayColumn,
                      dayCount("users", tr("Users", "Usuarios")),
                      dayCount("newUsers", tr("New", "Nuevos")),
                      dayCount("sessions", tr("Sessions", "Sesiones")),
                    ]}
                    {...dailyFile}
                  />
                  <CsvButton
                    report="sessions"
                    title={tr("Sessions", "Sesiones")}
                    columns={[dayColumn, dayCount("sessions", tr("Sessions", "Sesiones"))]}
                    {...dailyFile}
                  />
                </>
              )}
              {errors && (
                <CsvButton
                  report="errors"
                  title={tr("Errors", "Errores")}
                  columns={[
                    dayColumn,
                    dayCount("errors", tr("Errors", "Errores")),
                    ...(stability ? [dayCount("crashed", tr("Sessions with crashes", "Sesiones con fallos"))] : []),
                  ]}
                  {...dailyFile}
                />
              )}
              {hasRevenue && (
                <CsvButton
                  report="revenue"
                  title={tr("Revenue", "Ingresos")}
                  columns={[
                    dayColumn,
                    { ...dayCount("revenue", tr("Revenue", "Ingresos")), csvLabel: usdHeader(tr("Revenue", "Ingresos")) },
                  ]}
                  {...dailyFile}
                />
              )}
            </CsvMenu>
          }
        >
          <Recorder
            days={dates}
            channels={channels}
            releases={releases.flags}
            label={tr("Vital signs per day: ", "Constantes vitales por día: ") + channels.map((c) => c.name).join(", ")}
          />
          {purchases && !hasRevenue && (
            <p className="muted small">
              <a href={link("settings")}>{tr("Connect RevenueCat", "Conecta RevenueCat")}</a>{" "}
              {tr("to see revenue here.", "para ver aquí los ingresos.")}
            </p>
          )}
        </Section>
      ) : (
        <Section title={tr("What this app uses", "Lo que usa esta app")}>
          {purchases && (
            <p className="muted small">
              <a href={link("settings")}>{tr("Connect RevenueCat", "Conecta RevenueCat")}</a>{" "}
              {tr("to see revenue here.", "para ver aquí los ingresos.")}
            </p>
          )}
          <Facts
            items={MODULES.filter((m) => modules.includes(m.id)).map((m) => ({
              label: m.name,
              value: <a href={link(m.id)}>{tr("Open", "Abrir")}</a>,
            }))}
          />
        </Section>
      )}

      <Tables app={app} data={data} modules={modules} latest={latest} issues={issues.data} />

      <MoreReadings data={data} days={days} modules={modules} />
    </div>
  );
};

const pair = (compared: { now: number | null; before: number | null } | undefined) => ({
  now: compared?.now,
  before: compared?.before,
});
