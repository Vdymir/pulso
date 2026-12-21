import "./metrics.css";
import { useEffect, useId, useState } from "react";
import type { AlertsState, Breakdown, Issue, Overview, PayerAlert, Revenue } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { attention, latestReleases } from "../attention.ts";
import { Attention } from "../attention.tsx";
import { BarList, type Column, DataTable, useCopy } from "../charts.tsx";
import { CsvButton, CsvMenu, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { Coverage, CoverageLine, DefinitionList } from "../definitions.tsx";
import { compact, counted, int, money, moneyCompact, netOf, pct, platformName, seconds } from "../format.ts";
import { useApi, useExtra, usePrevious, useReleases } from "../hooks.ts";
import { LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";
import { type Channel, crashFreeDomain, Recorder, RecorderTable } from "../recorder.tsx";
import { Change, Facts, Loading, Section, useCompared, useSectionCounts } from "../section.tsx";
import { useAccess } from "../session.tsx";

type Day = Overview["daily"][number];
type Named = Overview["topEvents"][number];

const isList = <T,>(x: unknown): x is T[] => Array.isArray(x);
const isRevenue = (x: unknown): x is Revenue => typeof (x as Revenue | null)?.kpis === "object";
const isAlerts = (x: unknown): x is AlertsState => Array.isArray((x as AlertsState | null)?.rules);
const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);

/** Nothing at all in the period: no usage, errors, events or purchases. */
const isEmpty = (o: Overview) =>
  !o.kpis.mau &&
  !o.kpis.activeSubscriptions &&
  o.topEvents.length === 0 &&
  o.topScreens.length === 0 &&
  o.daily.every((d) => !d.users && !d.sessions && !d.errors && !d.revenue && !d.refunds);

// ───────── Columns ─────────

/** Same thresholds as <Health>, but it says the limit: a version nobody updates from is not worth the word "critical". */
const CrashFree = ({ value }: { value: number | null | undefined }) =>
  typeof value === "number" && value < 0.98 ? (
    <span className="status act">
      <LevelIcon level="act" size={12} />
      {tr(`${pct(value)}, below 98%`, `${pct(value)}, menos del 98 %`)}
    </span>
  ) : (
    pct(value)
  );

const breakdownColumns = (label: string, name: (value: string) => string = (v) => v): Column<Breakdown>[] => [
  { key: "v", label, render: (r) => <strong>{name(r.value)}</strong>, value: (r) => r.value },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
  { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (r) => int(r.sessions), value: (r) => r.sessions },
  {
    key: "cf",
    label: tr("Crash-free sessions", "Sesiones sin fallos"),
    num: true,
    csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
    value: (r) => r.crash_free,
    render: (r) => <CrashFree value={r.crash_free} />,
  },
];

const namedColumns = (label: string): Column<Named>[] => [
  { key: "n", label, render: (r) => r.name, value: (r) => r.name },
  { key: "c", label: tr("Count", "Veces"), render: (r) => int(r.count), value: (r) => r.count },
  { key: "u", label: tr("Users", "Usuarios"), render: (r) => int(r.users), value: (r) => r.users },
];

const dayColumn: Column<Day> = { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day };
const dayCount = (key: keyof Day, label: string): Column<Day> => ({
  key,
  label,
  num: true,
  render: (r) => int(Number(r[key])),
  value: (r) => r[key],
});

// ───────── Screen ─────────

export const OverviewTab = ({ app, days }: TabProps) => {
  const { data, error, loading, reload } = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  const empty = !!data && isEmpty(data);
  // A quiet range is not a new app: look at the whole year before showing how to install the SDK.
  const year = useExtra(empty ? `/api/apps/${app.id}/overview?days=365` : null, isOverview);
  const isNew = empty && (year.data ? isEmpty(year.data) : false);

  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data || (empty && !year.settled))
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
  const [explained, setExplained] = useState(false);
  const definitions = useId();
  const k = data.kpis;
  const base = `/api/apps/${app.id}`;
  // The days on screen, which lag behind the range while a new one loads. Everything extra follows them.
  const days = data.daily.length;
  const releases = useReleases(app.id, days);
  const previous = usePrevious(app.id, days);
  const issues = useExtra(`${base}/issues?days=${days}`, isList<Issue>);
  const payers = useExtra(`${base}/payer-alerts?days=${days}`, isList<PayerAlert>);
  const first = releases.settled && issues.settled && payers.settled;
  const revenue = useExtra(first ? `${base}/revenue?days=${days}` : null, isRevenue);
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
    !!k.netRevenue || !!k.mrr || !!k.activeSubscriptions || data.daily.some((d) => d.revenue !== 0 || !!d.refunds);
  const link = (section: string) => `#/apps/${app.id}/${section}`;

  const channels: Channel[] = [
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

  const versionColumns = breakdownColumns(tr("Version", "Versión"));
  const platformColumns: Column<Breakdown>[] = [
    ...breakdownColumns(tr("Platform", "Plataforma"), platformName),
    {
      key: "latest",
      label: tr("On the latest release", "En la última versión"),
      num: true,
      render: (r) => <CrashFree value={latest.find((l) => l.platform === r.value)?.release.crashFreeSessions} />,
    },
  ];
  const eventColumns = namedColumns(tr("Event", "Evento"));
  const screenColumns = namedColumns(tr("Screen", "Pantalla"));
  const reached = (r: Named) => counted(r.users, tr("user", "usuario"), tr("users", "usuarios"));
  const eventLink = (r: Named) => link(`events/${encodeURIComponent(r.name)}`);
  const dailyFile = { rows: data.daily, range };

  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <Attention
        items={attention(
          {
            issues: issues.data,
            payers: payers.data,
            releases: releases.data,
            revenue: revenue.data?.kpis,
            alerts: alerts.data?.rules,
          },
          app,
          days,
        )}
        pending={sources.some((s) => !s.settled) || !first}
        incomplete={sources.some((s) => s.failed)}
        tools={<a href={link("errors")}>{tr("See all issues", "Ver todas las incidencias")}</a>}
      />

      <Section
        title={tr("Vital signs", "Constantes vitales")}
        table={<RecorderTable days={dates} channels={channels} />}
        tools={
          <CsvMenu>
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
            <CsvButton
              report="errors"
              title={tr("Errors", "Errores")}
              columns={[
                dayColumn,
                dayCount("errors", tr("Errors", "Errores")),
                dayCount("crashed", tr("Sessions with crashes", "Sesiones con fallos")),
              ]}
              {...dailyFile}
            />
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
        {!hasRevenue && (
          <p className="muted small">
            <a href={link("settings")}>{tr("Connect RevenueCat", "Conecta RevenueCat")}</a>{" "}
            {tr("to see revenue here.", "para ver aquí los ingresos.")}
          </p>
        )}
      </Section>

      <div className="cols">
        <Section
          title={tr("Releases", "Versiones")}
          tools={
            <CsvButton
              report="versions"
              title={tr("Versions", "Versiones")}
              columns={versionColumns}
              rows={data.versions}
              range={range}
            />
          }
        >
          <DataTable rows={data.versions} columns={versionColumns} limit={10} />
        </Section>
        <Section
          title={tr("Platforms", "Plataformas")}
          tools={
            <CsvButton
              report="platforms"
              title={tr("Platforms", "Plataformas")}
              columns={platformColumns}
              rows={data.platforms}
              range={range}
            />
          }
        >
          <DataTable rows={data.platforms} columns={platformColumns} />
        </Section>
        <Section
          title={tr("Top events", "Eventos más frecuentes")}
          tools={
            <CsvButton
              report="top-events"
              title={tr("Top events", "Eventos más frecuentes")}
              columns={eventColumns}
              rows={data.topEvents}
              range={range}
            />
          }
        >
          <BarList
            rows={data.topEvents.slice(0, 8)}
            mono
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={reached}
            href={eventLink}
          />
        </Section>
        <Section
          title={tr("Top screens", "Pantallas más vistas")}
          tools={
            <CsvButton
              report="top-screens"
              title={tr("Most viewed screens", "Pantallas más vistas")}
              columns={screenColumns}
              rows={data.topScreens}
              range={range}
            />
          }
        >
          <BarList
            rows={data.topScreens.slice(0, 8)}
            label={(r) => r.name}
            value={(r) => r.count}
            format={compact}
            detail={reached}
            href={eventLink}
          />
        </Section>
      </div>

      <Section
        title={tr("More readings", "Más lecturas")}
        tools={
          <button type="button" aria-expanded={explained} aria-controls={definitions} onClick={() => setExplained(!explained)}>
            {tr("How these are measured", "Cómo se miden")}
          </button>
        }
      >
        <Facts
          items={[
            { label: tr("Daily active users", "Usuarios activos al día"), value: compact(k.dau) },
            { label: tr("Weekly active users", "Usuarios activos a la semana"), value: compact(k.wau) },
            { label: tr("Monthly active users", "Usuarios activos al mes"), value: compact(k.mau) },
            { label: tr("Stickiness, DAU / MAU", "Recurrencia, DAU / MAU"), value: k.mau ? pct(k.dau / k.mau) : "—" },
            { label: tr("Crash-free users", "Usuarios sin fallos"), value: pct(k.crashFreeUsers) },
            { label: tr("Revenue per user (ARPU)", "Ingresos por usuario (ARPU)"), value: money(k.arpu) },
            { label: tr("Active subscriptions", "Suscripciones activas"), value: int(k.activeSubscriptions) },
            { label: tr("New feedback", "Feedback nuevo"), value: int(k.newFeedback) },
          ]}
        />
        <div id={definitions} className="definitions" hidden={!explained}>
          <p>
            {tr(
              `Figures cover ${days} days, today included. Changes compare the ${days} complete days that end yesterday with the ${days} days before them.`,
              `Las cifras abarcan ${days} días, hoy incluido. Los cambios comparan los ${days} días completos que acaban ayer con los ${days} anteriores.`,
            )}
          </p>
          <DefinitionList
            metrics={["activeUsers", "newUsers", "dauWauMau", "sessions", "netRevenue", "mrr", "activeSubscriptions", "arpu"]}
          />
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
        </div>
      </Section>
    </div>
  );
};

const pair = (compared: { now: number | null; before: number | null } | undefined) => ({
  now: compared?.now,
  before: compared?.before,
});

// ───────── New app ─────────

const CHECK_EVERY = 10_000;

const Snippet = ({ code }: { code: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div className="snippet">
      <pre>{code}</pre>
      <button type="button" className="quiet" onClick={() => copy(code)}>
        {copied === code ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}
      </button>
    </div>
  );
};

/** Before the first event: how to send it. The page checks on its own and leaves this state when data arrives. */
const NewApp = ({ app, reload }: { app: TabProps["app"]; reload: () => void }) => {
  const { can } = useAccess();
  const link = (section: string) => `#/apps/${app.id}/${section}`;
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = setInterval(check, CHECK_EVERY);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [reload]);
  return (
    <>
      <Section title={tr("Waiting for the first event", "Esperando el primer evento")}>
        <div className="flatline" aria-hidden="true" />
        <ol className="steps">
          <li>
            <h3>{tr("Install the SDK", "Instala el SDK")}</h3>
            <Snippet code="npx @vdymirlabs/pulso-cli init" />
            <p className="muted small">
              {tr(
                "Other platforms: Swift, Kotlin, Flutter, Kotlin Multiplatform",
                "Otras plataformas: Swift, Kotlin, Flutter, Kotlin Multiplatform",
              )}
            </p>
          </li>
          <li>
            <h3>{tr("Create the client with this app’s key", "Crea el cliente con la clave de esta app")}</h3>
            <Snippet code={`createPulso({\n  endpoint: "${window.location.origin}",\n  publicKey: "${app.publicKey}",\n});`} />
            <p className="muted small">
              {tr(
                "The key is public. Never ship an admin or API token.",
                "La clave es pública. Nunca incluyas un token de administrador o de API.",
              )}
            </p>
          </li>
          <li>
            <h3>{tr("Open your app", "Abre tu app")}</h3>
            <p>
              {tr(
                "This page checks for new data every 10 seconds and fills in on its own.",
                "Esta página busca datos nuevos cada 10 segundos y se completa sola.",
              )}
            </p>
            <p className="muted small">
              {tr(
                "Nothing after a minute? SDK health shows what the server received.",
                "¿Nada después de un minuto? Salud del SDK muestra lo que ha recibido el servidor.",
              )}
            </p>
            <a className="btn" href={link("sdk-health")}>
              {tr("Open SDK health", "Abrir Salud del SDK")}
            </a>
          </li>
        </ol>
      </Section>
      <Section title={tr("Then, when you need them", "Después, cuando lo necesites")}>
        <Facts
          items={[
            {
              label: tr("Revenue", "Ingresos"),
              value: <a href={link("settings")}>{tr("Connect RevenueCat", "Conectar RevenueCat")}</a>,
            },
            {
              label: tr("Readable stack traces", "Trazas legibles"),
              value: <a href={link("settings")}>{tr("Upload debug files", "Subir archivos de depuración")}</a>,
            },
            {
              label: tr("A daily summary", "Un resumen diario"),
              value: <a href={link("alerts")}>{tr("Create a digest", "Crear un resumen")}</a>,
            },
            ...(can("admin")
              ? [{ label: tr("Your team", "Tu equipo"), value: <a href="#/access">{tr("Invite people", "Invitar a gente")}</a> }]
              : []),
          ]}
        />
      </Section>
    </>
  );
};
