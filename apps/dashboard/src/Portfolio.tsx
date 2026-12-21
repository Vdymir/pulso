import "./styles/decide.css";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { type AppInfo, api, type Portfolio as PortfolioData, type ReportRun } from "./api.ts";
import { attention, latestReleases, portfolioAttention, rankAttention } from "./attention.ts";
import { Attention } from "./attention.tsx";
import { type Column, CopyField, DataTable, Health, isPartialDay, keyHint, stepDay, useWidth } from "./charts.tsx";
import { CsvButton, CsvMenu, CsvScope, ratioHeader, usdHeader } from "./CsvButton.tsx";
import { spanOf } from "./csv.ts";
import { Dialog } from "./Dialog.tsx";
import { compact, counted, int, money, moneyCompact, netOf, pct, shortDay } from "./format.ts";
import { type Compared, go, useApi, useDays, useExtra } from "./hooks.ts";
import { IncidentCenter, type IncidentPage, incidentsPath } from "./IncidentCenter.tsx";
import { LevelIcon } from "./level.tsx";
import { tr } from "./locale.ts";
import { completeDays, daysToCompare, splitDaily } from "./period.ts";
import { RangeFilter } from "./RangeFilter.tsx";
import { Change, Loading, PageHead, Period, Readings, Section, useCompared } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { PortfolioShell } from "./shell.tsx";
import type { ReleaseHealth } from "./tabs/Releases.tsx";

type App = PortfolioData["apps"][number];
type Day = App["daily"][number];

/** Form and result of one creation; it mounts with the dialog, so reopening starts clean. */
const NewAppForm = ({ titleId, onCreated, onClose }: { titleId: string; onCreated: () => void; onClose: () => void }) => {
  const [name, setName] = useState("");
  const [created, setCreated] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The Create button unmounts with the form: move focus to the new heading so it is not lost.
  useEffect(() => {
    if (created) heading.current?.focus();
  }, [created]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setCreated(await api<AppInfo>("/api/apps", { method: "POST", body: { name } }));
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return created ? (
    <>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {tr("“", "«")}
        {created.name}
        {tr("” created", "» creada")}
      </h2>
      <CopyField label={tr("Public key (SDK)", "Clave pública (SDK)")} value={created.publicKey} />
      <CopyField label={tr("RevenueCat webhook", "Webhook de RevenueCat")} value={created.revenueCat.webhookUrl} />
      {created.revenueCat.authorizationHeader && (
        <CopyField
          label={tr("Webhook authorization header", "Authorization header del webhook")}
          value={created.revenueCat.authorizationHeader}
        />
      )}
      <div className="row">
        <button type="button" className="primary" onClick={() => go(`/apps/${created.id}/settings`)}>
          {tr("View setup instructions", "Ver instrucciones de instalación")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </>
  ) : (
    <form className="stack" onSubmit={create}>
      <h2 id={titleId}>{tr("New app", "Nueva app")}</h2>
      <input
        data-autofocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={tr("App name", "Nombre de la app")}
        aria-label={tr("App name", "Nombre de la app")}
      />
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!name.trim()}>
          {tr("Create", "Crear")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

const NewApp = ({ onCreated }: { onCreated: () => void }) => {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = () => setOpen(false);
  // The button stays mounted while the dialog is open, so the dialog can give focus back to it.
  return (
    <>
      <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {tr("New app", "Nueva app")}
      </button>
      {open && (
        <Dialog labelledBy={titleId} onClose={close}>
          <NewAppForm titleId={titleId} onCreated={onCreated} onClose={close} />
        </Dialog>
      )}
    </>
  );
};

// ───────── What each app adds ─────────

const AT_ONCE = 4;

interface Task {
  key: string;
  path: string;
  body?: unknown;
}

/**
 * Answers to many requests nobody has to wait for, by key, at most four at a time so that a long list of apps does not
 * flood the server. Null means that it failed. Like `useExtra`, it never shows an error.
 */
const useEach = (tasks: Task[]) => {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const latest = useRef({ tasks, answers });
  latest.current = { tasks, answers };
  const signature = tasks.map((t) => t.key).join("\n");
  useEffect(() => {
    let live = true;
    const queue = latest.current.tasks.filter((t) => !(t.key in latest.current.answers));
    const work = async () => {
      for (let task = queue.shift(); live && task; task = queue.shift()) {
        const { key, path, body } = task;
        const answer = await api<unknown>(path, body === undefined ? {} : { method: "POST", body }).catch(() => null);
        if (live) setAnswers((all) => ({ ...all, [key]: answer }));
      }
    };
    for (let i = 0; i < AT_ONCE; i++) void work();
    return () => {
      live = false;
    };
  }, [signature]);
  return answers;
};

const isPortfolio = (x: unknown): x is PortfolioData => Array.isArray((x as PortfolioData | null)?.apps);
const isPage = (x: unknown): x is IncidentPage => Array.isArray((x as IncidentPage | null)?.rows);
const isHealth = (x: unknown): x is ReleaseHealth => Array.isArray((x as ReleaseHealth | null)?.platforms);
const isRun = (x: unknown): x is ReportRun => Array.isArray((x as ReportRun | null)?.widgets);

const active = (d: Day) => d.users > 0 || d.revenue !== 0 || !!d.refunds;
const net = (days: Day[]) => days.reduce((sum, d) => sum + netOf(d), 0);
/** Net revenue of the complete days against those before, or undefined when there is not enough before to compare. */
const netChange = (daily: Day[], days: number): Compared | undefined => {
  const split = splitDaily(daily, days, active);
  return split?.comparable ? { now: net(split.recent), before: net(split.earlier) } : undefined;
};

/** One day after another, added up over all the apps. */
const addUp = (apps: App[]): Day[] =>
  (apps[0]?.daily ?? []).map((d, i) => ({
    day: d.day,
    users: apps.reduce((sum, a) => sum + (a.daily[i]?.users ?? 0), 0),
    revenue: apps.reduce((sum, a) => sum + (a.daily[i]?.revenue ?? 0), 0),
    refunds: apps.reduce((sum, a) => sum + (a.daily[i]?.refunds ?? 0), 0),
  }));

// ───────── By app ─────────

/** The next round number, so the shared scale can be said in words. */
export const roundUp = (max: number) => {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * power >= max * 0.999) ?? 10) * power;
};

/** A round amount without its empty cents. */
const whole = (n: number) => money(n).replace(/[.,]00(?=\D*$)/, "");

const HEIGHT = 44;

/**
 * A figure and its trace. Every app draws a metric on the same scale, `max`, so equal heights are equal amounts.
 * Pointing at a day, or reaching it with the arrow keys, puts that day in the place of the figure.
 */
const Metric = ({
  name,
  app,
  reading,
  change,
  daily,
  value,
  max,
  format,
  bars = false,
}: {
  name: string;
  app: string;
  reading: string;
  change: ReactNode;
  daily: Day[];
  value: (day: Day) => number;
  max: number;
  format: (n: number) => string;
  bars?: boolean;
}) => {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const [announced, setAnnounced] = useState("");
  const n = daily.length;
  const day = at === null ? undefined : daily[at];
  const band = width / Math.max(n, 1);
  const x = (i: number) => (i + 0.5) * band;
  // More refunds than sales are not drawn below the line: the scale is about size, and the figure has the sign.
  const y = (v: number) => HEIGHT - 1 - (Math.max(0, Math.min(v, max)) / max) * (HEIGHT - 4);
  const partial = n > 1 && isPartialDay((daily[n - 1] as Day).day);
  const last = partial ? n - 2 : n - 1;
  const point = (i: number) => `${x(i).toFixed(1)},${y(value(daily[i] as Day)).toFixed(1)}`;
  const clear = () => {
    setAt(null);
    setAnnounced("");
  };
  return (
    <div className="app-metric">
      <div>
        <span className="app-label">{name}</span>
        <span className="figure">{day ? format(value(day)) : reading}</span>
        <span className="sub">{day ? shortDay(day.day) : change}</span>
      </div>
      <div
        ref={ref}
        className="app-trace rec-trace"
        role="img"
        tabIndex={0}
        aria-label={`${tr(`${name} per day in ${app}`, `${name} por día en ${app}`)}. ${keyHint()}`}
        onPointerDown={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setAt(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / band))));
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setAt(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / band))));
        }}
        onPointerLeave={clear}
        onPointerCancel={clear}
        onBlur={clear}
        onKeyDown={(e) => {
          const next = stepDay(e.key, at, n);
          if (next === undefined) return;
          e.preventDefault();
          setAt(next);
          const read = next === null ? undefined : daily[next];
          setAnnounced(read ? `${shortDay(read.day)}: ${format(value(read))}` : "");
        }}
      >
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {daily.map((d, i) =>
            new Date(`${d.day}T00:00:00Z`).getUTCDay() === 1 ? (
              <line key={d.day} className="rec-grid" x1={x(i)} x2={x(i)} y1={0} y2={HEIGHT} />
            ) : null,
          )}
          <line className="rec-grid" x1={0} x2={width} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} />
          {bars ? (
            daily.map((d, i) =>
              value(d) > 0 ? (
                <rect
                  key={d.day}
                  className="rec-bar"
                  x={x(i) - Math.max(band * 0.56, 1.5) / 2}
                  y={Math.min(y(value(d)), HEIGHT - 2)}
                  width={Math.max(band * 0.56, 1.5)}
                  height={Math.max(HEIGHT - 1 - y(value(d)), 1)}
                  opacity={partial && i === n - 1 ? 0.55 : undefined}
                />
              ) : null,
            )
          ) : (
            <>
              {last > 0 && <path className="rec-line" d={`M${Array.from({ length: last + 1 }, (_, i) => point(i)).join("L")}`} />}
              {partial && <path className="rec-line rec-today" d={`M${point(n - 2)}L${point(n - 1)}`} />}
            </>
          )}
          {at !== null && <line className="rec-cursor" x1={x(at)} x2={x(at)} y1={0} y2={HEIGHT} />}
        </svg>
      </div>
      <span className="visually-hidden" aria-live="polite">
        {announced}
      </span>
    </div>
  );
};

/** Crash-free sessions on the latest release, which is what people run now, with the period's figure when it differs. */
const Stability = ({ app, health, days }: { app: App; health: ReleaseHealth | null; days: number }) => {
  const latest = health ? latestReleases(health) : [];
  const sessions = latest.reduce((sum, l) => sum + l.release.sessions, 0);
  const crashed = latest.reduce((sum, l) => sum + l.release.crashedSessions, 0);
  const versions = [...new Set(latest.map((l) => l.release.version))];
  const value = sessions > 0 ? 1 - crashed / sessions : app.crashFreeSessions;
  const overall = pct(app.crashFreeSessions);
  const level = value === null || value >= 0.995 ? null : value >= 0.98 ? "watch" : "act";
  const scope =
    sessions === 0
      ? value !== null && tr(`in ${days} days`, `en ${days} días`)
      : (versions.length === 1
          ? tr(`on ${versions[0]}`, `en la ${versions[0]}`)
          : tr("on the latest releases", "en las últimas versiones")) +
        (overall === pct(value) ? "" : tr(`, ${overall} in all`, `, ${overall} en total`));
  return (
    <div className="app-stability">
      <span className="app-label">{tr("Crash-free sessions", "Sesiones sin fallos")}</span>
      <span className={`figure${level ? ` status ${level}` : ""}`}>
        {level && <LevelIcon level={level} />}
        {pct(value)}
      </span>
      <span className="sub">{scope}</span>
    </div>
  );
};

const FIRST = 8;

// ───────── Screen ─────────

const Loaded = ({ data, loading }: { data: PortfolioData; loading: boolean }) => {
  const { apps, totals } = data;
  const [all, setAll] = useState(false);
  // The days on screen, which lag behind the range while a new one loads. Everything extra follows them.
  const days = apps[0]?.daily.length ?? 0;
  const ranked = [...apps].sort((a, b) => b.netRevenue - a.netRevenue);
  const shown = all ? ranked : ranked.slice(0, FIRST);
  const incidents = useExtra(incidentsPath(days), isPage);
  const longer = useExtra(`/api/portfolio?days=${daysToCompare(days)}`, isPortfolio).data;

  const key = (kind: string, a: App) => `${kind}:${a.id}:${days}`;
  const answers = useEach(
    incidents.settled
      ? [
          ...shown.map((a) => ({ key: key("health", a), path: `/api/apps/${a.id}/release-health?days=${days}` })),
          ...shown.map((a) => ({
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
  const open = apps.reduce((sum, a) => sum + a.openIssues, 0);
  const listed = items.slice(0, 5).filter((item) => item.id.startsWith("issue-")).length;
  const checking = !incidents.settled || shown.some((a) => !(key("health", a) in answers));

  // ── Files and table: the same as always, in the order of the server
  const range = spanOf(apps[0]?.daily ?? []);
  const merged = (apps[0]?.daily ?? []).map((d, i) => ({ day: d.day, at: i }));
  const count = (key: string, label: string, value: (a: App) => number): Column<App> => ({
    key,
    label,
    num: true,
    render: (a) => int(value(a)),
    value,
  });
  const amount = (key: string, label: string, value: (a: App) => number | null): Column<App> => ({
    key,
    label,
    num: true,
    render: (a) => money(value(a)),
    csvLabel: usdHeader(label),
    value,
  });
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
    count("au", tr("Active users", "Usuarios activos"), (a) => a.activeUsers),
    count("mau", "MAU", (a) => a.mau),
    amount("rev", tr("Net revenue", "Ingresos netos"), (a) => a.netRevenue),
    amount("mrr", "MRR", (a) => a.mrr),
    count("subs", tr("Subscriptions", "Suscripciones"), (a) => a.activeSubscriptions),
    amount("arpu", "ARPU", (a) => a.arpu),
    {
      key: "cf",
      label: tr("Crash-free sessions", "Sesiones sin fallos"),
      render: (a) => <Health value={a.crashFreeSessions} />,
      csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
      value: (a) => a.crashFreeSessions,
    },
    count("iss", tr("Open issues", "Incidencias abiertas"), (a) => a.openIssues),
    count("fb", tr("New feedback", "Feedback nuevo"), (a) => a.newFeedback),
  ];
  type Row = (typeof merged)[number];
  const perApp = (value: (d: Day | undefined) => number, header: (name: string) => string): Column<Row>[] => [
    { key: "day", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
    ...apps.slice(0, FIRST).map((a): Column<Row> => ({
      key: a.id,
      label: a.name,
      render: (r) => value(a.daily[r.at]),
      csvLabel: header(a.name),
      value: (r) => value(a.daily[r.at]),
    })),
  ];
  const file = { range, disabled: loading };

  const most = (value: (d: Day) => number) => roundUp(Math.max(0, ...shown.flatMap((a) => a.daily.map(value))));
  const usersMax = most((d) => d.users);
  const netMax = most(netOf);
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <Attention
        items={items}
        pending={checking}
        incomplete={incidents.failed || shown.some((a) => answers[key("health", a)] === null)}
        note={
          listed > 0 &&
          tr(
            `${int(listed)} of ${counted(open, "open issue", "open issues")}`,
            `${int(listed)} de ${counted(open, "incidencia abierta", "incidencias abiertas")}`,
          )
        }
        tools={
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
        }
      />

      <Section
        className="lead-fit"
        title={tr("All apps", "Todas las apps")}
        note={
          apps.length > 1
            ? tr(`${apps.length} apps, with their active users added up`, `${apps.length} apps, con sus usuarios activos sumados`)
            : counted(apps.length, "app", "apps")
        }
      >
        <Readings
          lead
          items={[
            {
              label: tr("Net revenue", "Ingresos netos"),
              value: money(totals.netRevenue),
              change: before.total && <Change now={before.total.now} before={before.total.before} days={days} />,
              note: before.total ? (
                <span aria-hidden="true">{tr(`on the ${days} days before`, `respecto a los ${days} días anteriores`)}</span>
              ) : (
                tr(`in ${days} days`, `en ${days} días`)
              ),
            },
            { label: tr("MRR now", "MRR ahora"), value: moneyCompact(totals.mrr) },
            {
              label: tr(`Active users in ${days} days`, `Usuarios activos en ${days} días`),
              value: compact(totals.activeUsers),
            },
            {
              label: tr("Active subscriptions now", "Suscripciones activas ahora"),
              value: compact(totals.activeSubscriptions),
            },
          ]}
        />
      </Section>

      <CsvScope value="portfolio">
        <Section
          title={tr("By app", "Por app")}
          table={<DataTable rows={ranked} columns={appColumns} />}
          tools={
            <CsvMenu>
              <CsvButton report="apps" title="Apps" columns={appColumns} rows={apps} {...file} />
              <CsvButton
                report="revenue-by-app"
                title={tr("Net revenue by app", "Ingresos netos por app")}
                columns={perApp((d) => (d ? netOf(d) : 0), usdHeader)}
                rows={merged}
                {...file}
              />
              <CsvButton
                report="users-by-app"
                title={tr("Active users by app", "Usuarios activos por app")}
                columns={perApp(
                  (d) => d?.users ?? 0,
                  (name) => name,
                )}
                rows={merged}
                {...file}
              />
            </CsvMenu>
          }
        >
          <ul className="apps">
            {shown.map((a) => {
              const users = usersChange(a);
              const revenue = before.byApp.get(a.id)?.net;
              return (
                <li key={a.id}>
                  <div className="app-name">
                    <a className="go" href={`#/apps/${a.id}/overview`}>
                      {a.name}
                    </a>
                    <span className="sub">
                      {counted(a.openIssues, tr("open issue", "incidencia abierta"), tr("open issues", "incidencias abiertas"))}
                    </span>
                    <span className="sub">
                      {tr(`${int(a.newFeedback)} new feedback`, `${int(a.newFeedback)} de feedback nuevo`)}
                    </span>
                  </div>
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
                  <Stability app={a} health={healthOf(a)} days={days} />
                </li>
              );
            })}
          </ul>
          {ranked.length > shown.length && (
            <button type="button" className="more" onClick={() => setAll(true)}>
              {tr(`Show all ${ranked.length}`, `Ver las ${ranked.length}`)}
            </button>
          )}
          <p className="sub apps-scale">
            {tr(
              `Traces share one scale, so the same height means the same amount in every app: up to ${int(usersMax)} users and ${whole(netMax)} a day.`,
              `Los trazos comparten escala: la misma altura es la misma cantidad en todas las apps, hasta ${int(usersMax)} usuarios y ${whole(netMax)} al día.`,
            )}
          </p>
        </Section>
      </CsvScope>

      <IncidentCenter key={days} id="incidents" days={days} first={incidents} />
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
