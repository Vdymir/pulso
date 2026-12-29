import "./metrics.css";
import "../styles/decide.css";
import type { ReactNode } from "react";
import type { Overview } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { isoTime, lastDays } from "../csv.ts";
import { ago, counted, date, int, pct, platformName } from "../format.ts";
import { releaseFlags, useApi, useExtra, usePrevious } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { decimal, tr } from "../locale.ts";
import { modulesOf } from "../modules.ts";
import { crashFreeDomain, Recorder } from "../recorder.tsx";
import { omittedPlatformsText } from "./releases/omitted.ts";
import { Change, Loading, Readings, Section, useCompared } from "../section.tsx";

export type Verdict = "regressed" | "improved" | "stable" | "insufficient" | "baseline";

export interface Release {
  version: string;
  firstSeen: number | null;
  lastSeen: number | null;
  sessions: number;
  users: number;
  crashedSessions: number;
  crashedUsers: number;
  crashFreeSessions: number | null;
  crashFreeUsers: number | null;
  adoption: number | null;
  latestUsers: number;
  errors: number;
  fatal: { linked: number; unlinked: number; unlinkedUsers: number };
  newIssues: number;
  buyers: { users: number; affected: number };
  comparison: { baseline: string | null; verdict: Verdict; sessionsDelta: number | null; usersDelta: number | null };
}

export interface ReleaseHealth {
  thresholds: { minSessions: number; minDrop: number };
  coverage: {
    sessions: number;
    versionedSessions: number;
    versionCoverage: number | null;
    fatalReports: number;
    linkedFatal: number;
    unlinkedFatal: number;
    unlinkedFatalUsers: number;
    fatalLinkage: number | null;
  };
  buyers: { affected: number };
  platforms: {
    platform: string;
    sessions: number;
    users: number;
    unlinkedFatal: number;
    regressions: number;
    releases: Release[];
  }[];
  /** Less common ones that are left out. */
  omittedPlatforms?: number;
}

const unknown = (value: string) => (value === "unknown" ? tr("Unknown", "Desconocida") : value);

/** Signed change in percentage points, such as "−1.2 pp". */
const points = (delta: number | null) => {
  if (delta === null) return "—";
  const value = decimal(Math.abs(delta * 100), 1);
  return `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${value} ${tr("pp", "p. p.")}`;
};

const VERDICTS: Record<Verdict, string> = {
  regressed: tr("Regressed", "Empeoró"),
  improved: tr("Improved", "Mejoró"),
  stable: tr("Stable", "Estable"),
  insufficient: tr("Not enough data", "Datos insuficientes"),
  baseline: tr("Baseline", "Referencia"),
};

/** Every figure of a release, as the file has always had them. */
const columns: Column<Release>[] = [
  {
    key: "v",
    label: tr("Version", "Versión"),
    render: (r) => <strong>{unknown(r.version)}</strong>,
    value: (r) => unknown(r.version),
  },
  {
    key: "a",
    label: tr("Adoption", "Adopción"),
    num: true,
    render: (r) => pct(r.adoption),
    csvLabel: ratioHeader(tr("Adoption", "Adopción")),
    value: (r) => r.adoption,
  },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
  {
    key: "s",
    label: tr("Sessions", "Sesiones"),
    num: true,
    render: (r) => int(r.sessions),
    value: (r) => r.sessions,
  },
  {
    key: "cfs",
    label: tr("Crash-free sessions", "Sesiones sin fallos"),
    render: (r) => pct(r.crashFreeSessions),
    csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
    value: (r) => r.crashFreeSessions,
  },
  {
    key: "cfu",
    label: tr("Crash-free users", "Usuarios sin fallos"),
    render: (r) => pct(r.crashFreeUsers),
    csvLabel: ratioHeader(tr("Crash-free users", "Usuarios sin fallos")),
    value: (r) => r.crashFreeUsers,
  },
  {
    key: "d",
    label: tr("Change", "Cambio"),
    num: true,
    render: (r) => points(r.comparison.sessionsDelta),
    csvLabel: ratioHeader(tr("Change in crash-free sessions", "Cambio en sesiones sin fallos")),
    value: (r) => r.comparison.sessionsDelta,
  },
  {
    key: "j",
    label: tr("Verdict", "Veredicto"),
    render: (r) => VERDICTS[r.comparison.verdict],
    value: (r) => VERDICTS[r.comparison.verdict],
    extra: [{ label: tr("Compared with", "Comparada con"), value: (r) => r.comparison.baseline }],
  },
  {
    key: "f",
    label: tr("Unlinked fatal", "Fatales sin sesión"),
    num: true,
    render: (r) =>
      r.fatal.unlinked ? `${int(r.fatal.unlinked)} (${int(r.fatal.unlinkedUsers)} ${tr("users", "usuarios")})` : "0",
    value: (r) => r.fatal.unlinked,
    extra: [{ label: tr("Users with unlinked fatal", "Usuarios con fatales sin sesión"), value: (r) => r.fatal.unlinkedUsers }],
  },
  {
    key: "n",
    label: tr("New issues", "Incidencias nuevas"),
    num: true,
    render: (r) => int(r.newIssues),
    value: (r) => r.newIssues,
  },
  {
    key: "b",
    label: tr("Buyers affected", "Compradores afectados"),
    num: true,
    render: (r) => `${int(r.buyers.affected)} / ${int(r.buyers.users)}`,
    value: (r) => r.buyers.affected,
    extra: [{ label: tr("Buyers", "Compradores"), value: (r) => r.buyers.users }],
  },
  {
    key: "l",
    label: tr("Last seen", "Visto por última vez"),
    render: (r) => date(r.lastSeen),
    value: (r) => isoTime(r.lastSeen),
  },
];

/** A figure with a second one under it. */
const Two = ({ children, sub }: { children: ReactNode; sub: ReactNode }) => (
  <span className="two">
    {children}
    {sub && <span className="sub">{sub}</span>}
  </span>
);

const LAST_SEEN: Column<Release> = {
  key: "l",
  label: tr("Last seen", "Última vez"),
  num: true,
  render: (r) => <span title={date(r.lastSeen)}>{ago(r.lastSeen)}</span>,
};
const file = (key: string) => columns.find((c) => c.key === key) as Column<Release>;

/** Without sessions there is no adoption nor stability, only the crashes and issues of each release. */
const crashColumns = (purchases: boolean): Column<Release>[] => [
  file("v"),
  { ...file("f"), label: tr("Crashes", "Cierres") },
  file("n"),
  ...(purchases ? [file("b")] : []),
];

/** The same figures, grouped so that a release fits in one row. Unlinked reports only take a column when there are any. */
const shownColumns = (unlinked: boolean, purchases: boolean): Column<Release>[] => [
  file("v"),
  {
    key: "a",
    label: tr("Adoption", "Adopción"),
    render: (r) => (
      <span className="share">
        <i aria-hidden="true">
          <b style={{ width: `${(r.adoption ?? 0) * 100}%` }} />
        </i>
        {pct(r.adoption)}
      </span>
    ),
  },
  {
    key: "u",
    label: tr("Users", "Usuarios"),
    num: true,
    render: (r) => <Two sub={counted(r.sessions, tr("session", "sesión"), tr("sessions", "sesiones"))}>{int(r.users)}</Two>,
  },
  {
    key: "cf",
    label: tr("Crash-free sessions", "Sesiones sin fallos"),
    num: true,
    render: (r) => (
      <Two sub={tr(`${pct(r.crashFreeUsers)} of users`, `${pct(r.crashFreeUsers)} de usuarios`)}>
        {r.crashFreeSessions !== null && r.crashFreeSessions < 0.98 ? (
          <span className="status act">
            <LevelIcon level="act" size={12} />
            {pct(r.crashFreeSessions)}
          </span>
        ) : (
          pct(r.crashFreeSessions)
        )}
      </Two>
    ),
  },
  file("d"),
  {
    key: "j",
    label: tr("Verdict", "Veredicto"),
    render: ({ comparison: { verdict, baseline } }) => (
      <Two sub={baseline && tr(`vs ${baseline}`, `frente a ${baseline}`)}>
        {verdict === "regressed" ? (
          <span className="status act">
            <LevelIcon level="act" size={12} />
            {VERDICTS[verdict]}
          </span>
        ) : (
          <span>{VERDICTS[verdict]}</span>
        )}
      </Two>
    ),
  },
  file("n"),
  ...(unlinked ? [file("f")] : []),
  ...(purchases ? [file("b")] : []),
  LAST_SEEN,
];

const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);
const crashFree = (d: Overview["daily"][number]) => (d.sessions > 0 ? 1 - d.crashed / d.sessions : null);

/** Stability per day with the first session of each release, to see what a release changed. */
const Stability = ({ appId, health, days }: { appId: string; health: ReleaseHealth; days: number }) => {
  const overview = useExtra(`/api/apps/${appId}/overview?days=${days}`, isOverview);
  const previous = usePrevious(appId, days);
  const change = previous?.change.crash_free_sessions;
  const daily = overview.data?.daily ?? [];
  const sessions = daily.reduce((sum, d) => sum + d.sessions, 0);
  const crashed = daily.reduce((sum, d) => sum + d.crashed, 0);
  useCompared(!!change && sessions > 0);
  if (overview.settled && sessions === 0) return null;
  const values = daily.map(crashFree);
  const before = previous?.before.map((d) => d && crashFree(d));
  return (
    <Section title={tr("Stability per day", "Estabilidad por día")} note={tr("All platforms", "Todas las plataformas")}>
      {overview.settled ? (
        <Recorder
          days={daily.map((d) => d.day)}
          releases={releaseFlags(health)}
          label={tr("Crash-free and crashed sessions per day", "Sesiones sin fallos y con fallos por día")}
          channels={[
            {
              name: tr("Crash-free sessions", "Sesiones sin fallos"),
              values,
              before,
              domain: crashFreeDomain(values, before),
              format: pct,
              reading: pct(1 - crashed / sessions),
              change: <Change now={change?.now} before={change?.before} days={days} unit="points" worse="down" />,
              note: tr(`in ${days} days`, `en ${days} días`),
            },
            {
              name: tr("Crashed sessions", "Sesiones con fallos"),
              kind: "bars",
              tone: "critical",
              values: daily.map((d) => d.crashed),
              before: previous?.before.map((d) => d && d.crashed),
              format: int,
              reading: int(crashed),
              note: tr(`of ${int(sessions)} sessions`, `de ${int(sessions)} sesiones`),
            },
          ]}
        />
      ) : (
        <Loading rows={1} height={230} />
      )}
    </Section>
  );
};

export const ReleasesTab = ({ app, days }: TabProps) => {
  const { data, error, loading, reload } = useApi<ReleaseHealth>(`/api/apps/${app.id}/release-health?days=${days}`);
  const failure = error && (
    <div className="error-box" role="alert">
      {error}{" "}
      <button type="button" onClick={reload}>
        {tr("Retry", "Reintentar")}
      </button>
    </div>
  );
  if (!data)
    return (
      failure || (
        <div className="stack">
          <Section title={tr("Stability per day", "Estabilidad por día")}>
            <Loading rows={1} height={230} />
          </Section>
          <section className="sec">
            <Loading rows={4} height={58} />
          </section>
        </div>
      )
    );
  if (data.platforms.length === 0)
    return (
      <div className="stack">
        {failure}
        <Section title={tr("No releases yet", "Aún no hay versiones")}>
          <p className="empty">
            {tr(
              "No sessions or crash reports in this period. Releases appear once the SDK sends an app version.",
              "Sin sesiones ni informes de fallos en este periodo. Las versiones aparecen cuando el SDK envía la versión de la app.",
            )}
          </p>
        </Section>
      </div>
    );
  const c = data.coverage;
  const regressions = data.platforms.flatMap((p) =>
    p.releases.filter((r) => r.comparison.verdict === "regressed").map((r) => ({ platform: p.platform, release: r })),
  );
  const minDrop = decimal(data.thresholds.minDrop * 100, 1);
  const purchases = modulesOf(app).includes("revenue");
  // Errors alone send no sessions unless the app asks for them.
  const measured = modulesOf(app).includes("analytics") || c.sessions > 0;
  const shown = measured ? shownColumns(c.unlinkedFatal > 0, purchases) : crashColumns(purchases);
  const buyers = {
    label: tr("Buyers affected", "Compradores afectados"),
    value: int(data.buyers.affected),
    note: tr("crashed or sent a fatal report", "con un fallo o un informe fatal"),
  };
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      {failure}
      {regressions.length > 0 && (
        <section className="sec attention" role="status" aria-label={tr("Regressions", "Regresiones")}>
          <div className="sec-head">
            <h2>{tr("Releases that got worse", "Versiones que empeoraron")}</h2>
          </div>
          <ul>
            {regressions.map(({ platform, release: r }) => (
              <li key={`${platform}/${r.version}`}>
                <Level level="act">{tr("Act now", "Actúa ya")}</Level>
                <div>
                  <strong>
                    {tr(
                      `${unknown(platform)} ${r.version} is less stable than ${r.comparison.baseline}`,
                      `${unknown(platform)} ${r.version} es menos estable que la ${r.comparison.baseline}`,
                    )}
                  </strong>
                  <p>
                    {tr(
                      `Crash-free sessions are at ${pct(r.crashFreeSessions)} (${points(r.comparison.sessionsDelta)}).`,
                      `Las sesiones sin fallos están en ${pct(r.crashFreeSessions)} (${points(r.comparison.sessionsDelta)}).`,
                    )}{" "}
                    {purchases &&
                      `${counted(
                        r.buyers.affected,
                        tr("buyer affected", "comprador afectado"),
                        tr("buyers affected", "compradores afectados"),
                      )}, `}
                    {counted(r.newIssues, tr("new issue", "incidencia nueva"), tr("new issues", "incidencias nuevas"))}.
                  </p>
                </div>
                <a className="btn" href={`#/apps/${app.id}/errors`}>
                  {tr("See errors", "Ver errores")}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Stability appId={app.id} health={data} days={days} />

      <section className="sec" aria-label={tr("Summary", "Resumen")}>
        <Readings
          items={
            !measured
              ? [
                  {
                    label: tr("Crashes", "Cierres"),
                    value: int(c.fatalReports),
                    note: tr("without sessions there is no crash-free rate", "sin sesiones no hay tasa sin fallos"),
                  },
                  {
                    label: tr("New issues", "Incidencias nuevas"),
                    value: int(data.platforms.flatMap((p) => p.releases).reduce((sum, r) => sum + r.newIssues, 0)),
                  },
                  ...(purchases ? [buyers] : []),
                ]
              : [
                  {
                    label: tr("Regressions", "Regresiones"),
                    value: int(regressions.length),
                    note: tr(
                      `across ${counted(data.platforms.length, "platform", "platforms")}`,
                      `en ${counted(data.platforms.length, "plataforma", "plataformas")}`,
                    ),
                  },
                  ...(purchases ? [buyers] : []),
                  {
                    label: tr("Unlinked fatal reports", "Informes fatales sin sesión"),
                    value: int(c.unlinkedFatal),
                    note:
                      c.unlinkedFatal > 0
                        ? tr(
                            `${int(c.unlinkedFatalUsers)} users, not in crash-free rates`,
                            `${int(c.unlinkedFatalUsers)} usuarios, fuera de las tasas sin fallos`,
                          )
                        : tr("every crash belongs to a session", "cada fallo pertenece a una sesión"),
                  },
                  {
                    label: tr("Sessions with a version", "Sesiones con versión"),
                    value: pct(c.versionCoverage),
                    note: tr(
                      `${int(c.versionedSessions)} of ${int(c.sessions)}`,
                      `${int(c.versionedSessions)} de ${int(c.sessions)}`,
                    ),
                  },
                ]
          }
        />
      </section>

      {data.platforms.map((p) => (
        <Section
          key={p.platform}
          label={unknown(p.platform)}
          title={platformName(p.platform)}
          note={
            !measured
              ? counted(p.unlinkedFatal, tr("crash", "cierre"), tr("crashes", "cierres"))
              : `${counted(p.users, tr("user", "usuario"), tr("users", "usuarios"))}, ${counted(
                  p.sessions,
                  tr("session", "sesión"),
                  tr("sessions", "sesiones"),
                )}${
                  p.unlinkedFatal > 0
                    ? `, ${counted(
                        p.unlinkedFatal,
                        tr("unlinked fatal report", "informe fatal sin sesión"),
                        tr("unlinked fatal reports", "informes fatales sin sesión"),
                      )}`
                    : ""
                }`
          }
          tools={
            <CsvButton
              report={`releases-${p.platform}`}
              title={unknown(p.platform)}
              columns={columns}
              rows={p.releases}
              range={lastDays(days)}
              disabled={loading}
            />
          }
        >
          <DataTable rows={p.releases} columns={shown} limit={10} />
        </Section>
      ))}
      {!!data.omittedPlatforms && <p className="sub">{omittedPlatformsText(data.omittedPlatforms)}</p>}

      <details className="card definitions">
        <summary>{tr("How these figures are measured", "Cómo se calculan estas cifras")}</summary>
        <dl>
          <dt>{tr("Attribution", "Atribución")}</dt>
          <dd>
            {tr(
              "Sessions, errors and crashes count toward the version and platform that produced them, not the version the user runs today.",
              "Las sesiones, errores y fallos cuentan para la versión y plataforma que los produjo, no para la que usa hoy cada usuario.",
            )}
          </dd>
          <dt>{tr("Adoption", "Adopción")}</dt>
          <dd>
            {tr(
              "Share of each platform's users whose latest session in the period ran this version.",
              "Porcentaje de usuarios de la plataforma cuya última sesión del periodo usó esta versión.",
            )}
          </dd>
          <dt>{tr("Fatal reports linked to a session", "Informes fatales con sesión")}</dt>
          <dd>
            {pct(c.fatalLinkage)}.{" "}
            {tr(
              `${int(c.linkedFatal)} of ${int(c.fatalReports)}. Native crashes collected on the next launch have no session, so they are counted apart and left out of crash-free rates.`,
              `${int(c.linkedFatal)} de ${int(c.fatalReports)}. Los fallos nativos recogidos en el siguiente arranque no tienen sesión: se cuentan aparte y no entran en las tasas sin fallos.`,
            )}
          </dd>
          <dt>{tr("Regression", "Regresión")}</dt>
          <dd>
            {tr(
              `Crash-free sessions fall at least ${minDrop} points below the closest older version, with ${data.thresholds.minSessions}+ sessions on both and 95% confidence.`,
              `Las sesiones sin fallos caen al menos ${minDrop} puntos frente a la versión anterior más cercana, con ${data.thresholds.minSessions} sesiones o más en ambas y un 95 % de confianza.`,
            )}
          </dd>
          <dt>{tr("Buyers", "Compradores")}</dt>
          <dd>
            {tr(
              "Users with a paid production purchase. Affected buyers had a crashed session or a fatal report, linked or not, on that version.",
              "Usuarios con una compra pagada en producción. Los afectados tuvieron una sesión con fallo o un informe fatal, con o sin sesión, en esa versión.",
            )}
          </dd>
        </dl>
      </details>
    </div>
  );
};
