import "./metrics.css";
import type { TabProps } from "../AppView.tsx";
import { DataTable, Health, Tile } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { isoTime, lastDays } from "../csv.ts";
import { compact, date, int, pct } from "../format.ts";
import { useApi } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import { MetricList } from "./MetricList.tsx";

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
}

const unknown = (value: string) => (value === "unknown" ? tr("Unknown", "Desconocida") : value);

/** Signed change in percentage points, such as "−1.2 pp". */
const points = (delta: number | null) => {
  if (delta === null) return "—";
  const value = decimal(Math.abs(delta * 100), 1);
  return `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${value} ${tr("pp", "p. p.")}`;
};

const VERDICT: Record<Verdict, [cls: string, icon: string, label: () => string]> = {
  regressed: ["critical", "✕", () => tr("Regressed", "Empeoró")],
  improved: ["good", "✓", () => tr("Improved", "Mejoró")],
  stable: ["good", "=", () => tr("Stable", "Estable")],
  insufficient: ["", "?", () => tr("Not enough data", "Datos insuficientes")],
  baseline: ["", "·", () => tr("Baseline", "Referencia")],
};

const VerdictBadge = ({ release }: { release: Release }) => {
  const [cls, icon, label] = VERDICT[release.comparison.verdict];
  const baseline = release.comparison.baseline;
  return (
    <span className={`status ${cls}`} title={baseline ? `${tr("Compared with", "Comparada con")} ${baseline}` : undefined}>
      <span className="icon" aria-hidden>
        {icon}
      </span>
      {label()}
      {baseline && <span className="muted small"> {tr(`vs ${baseline}`, `frente a ${baseline}`)}</span>}
    </span>
  );
};

const columns = [
  {
    key: "v",
    label: tr("Version", "Versión"),
    render: (r: Release) => <strong>{unknown(r.version)}</strong>,
    value: (r: Release) => unknown(r.version),
  },
  {
    key: "a",
    label: tr("Adoption", "Adopción"),
    num: true,
    render: (r: Release) => pct(r.adoption),
    csvLabel: ratioHeader(tr("Adoption", "Adopción")),
    value: (r: Release) => r.adoption,
  },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r: Release) => int(r.users), value: (r: Release) => r.users },
  {
    key: "s",
    label: tr("Sessions", "Sesiones"),
    num: true,
    render: (r: Release) => int(r.sessions),
    value: (r: Release) => r.sessions,
  },
  {
    key: "cfs",
    label: tr("Crash-free sessions", "Sesiones sin fallos"),
    render: (r: Release) => <Health value={r.crashFreeSessions} />,
    csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
    value: (r: Release) => r.crashFreeSessions,
  },
  {
    key: "cfu",
    label: tr("Crash-free users", "Usuarios sin fallos"),
    render: (r: Release) => <Health value={r.crashFreeUsers} />,
    csvLabel: ratioHeader(tr("Crash-free users", "Usuarios sin fallos")),
    value: (r: Release) => r.crashFreeUsers,
  },
  {
    key: "d",
    label: tr("Change", "Cambio"),
    num: true,
    render: (r: Release) => points(r.comparison.sessionsDelta),
    csvLabel: ratioHeader(tr("Change in crash-free sessions", "Cambio en sesiones sin fallos")),
    value: (r: Release) => r.comparison.sessionsDelta,
  },
  {
    key: "j",
    label: tr("Verdict", "Veredicto"),
    render: (r: Release) => <VerdictBadge release={r} />,
    value: (r: Release) => VERDICT[r.comparison.verdict][2](),
    extra: [{ label: tr("Compared with", "Comparada con"), value: (r: Release) => r.comparison.baseline }],
  },
  {
    key: "f",
    label: tr("Unlinked fatal", "Fatales sin sesión"),
    num: true,
    render: (r: Release) =>
      r.fatal.unlinked ? `${int(r.fatal.unlinked)} (${int(r.fatal.unlinkedUsers)} ${tr("users", "usuarios")})` : "0",
    value: (r: Release) => r.fatal.unlinked,
    extra: [
      { label: tr("Users with unlinked fatal", "Usuarios con fatales sin sesión"), value: (r: Release) => r.fatal.unlinkedUsers },
    ],
  },
  {
    key: "n",
    label: tr("New issues", "Incidencias nuevas"),
    num: true,
    render: (r: Release) => int(r.newIssues),
    value: (r: Release) => r.newIssues,
  },
  {
    key: "b",
    label: tr("Buyers affected", "Compradores afectados"),
    num: true,
    render: (r: Release) => `${int(r.buyers.affected)} / ${int(r.buyers.users)}`,
    value: (r: Release) => r.buyers.affected,
    extra: [{ label: tr("Buyers", "Compradores"), value: (r: Release) => r.buyers.users }],
  },
  {
    key: "l",
    label: tr("Last seen", "Visto por última vez"),
    render: (r: Release) => date(r.lastSeen),
    value: (r: Release) => isoTime(r.lastSeen),
  },
];

export const ReleasesTab = ({ app, days }: TabProps) => {
  const { data, error, loading } = useApi<ReleaseHealth>(`/api/apps/${app.id}/release-health?days=${days}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  if (data.platforms.length === 0)
    return (
      <div className="card empty">
        {tr(
          "No sessions or crash reports in this period. Releases appear once the SDK sends an app version.",
          "Sin sesiones ni informes de fallos en este periodo. Las versiones aparecen cuando el SDK envía la versión de la app.",
        )}
      </div>
    );
  const c = data.coverage;
  const regressions = data.platforms.flatMap((p) =>
    p.releases.filter((r) => r.comparison.verdict === "regressed").map((r) => ({ platform: p.platform, release: r })),
  );
  const minDrop = decimal(data.thresholds.minDrop * 100, 1);
  return (
    <div className={`stack metrics${loading ? " loading" : ""}`}>
      <section className="metrics-kpis" aria-label={tr("Summary", "Resumen")}>
        <Tile
          label={tr("Regressions", "Regresiones")}
          value={int(regressions.length)}
          hint={tr(`across ${data.platforms.length} platforms`, `en ${data.platforms.length} plataformas`)}
        />
        <Tile
          label={tr("Buyers affected", "Compradores afectados")}
          value={int(data.buyers.affected)}
          hint={tr("crashed or sent a fatal report", "con un fallo o un informe fatal")}
        />
        <Tile
          label={tr("Unlinked fatal reports", "Fatales sin sesión")}
          value={compact(c.unlinkedFatal)}
          hint={tr(
            `${int(c.unlinkedFatalUsers)} users · not in crash-free rates`,
            `${int(c.unlinkedFatalUsers)} usuarios · fuera de las tasas sin fallos`,
          )}
        />
        <Tile
          label={tr("Version coverage", "Cobertura de versión")}
          value={pct(c.versionCoverage)}
          hint={tr(
            `${int(c.versionedSessions)} of ${int(c.sessions)} sessions`,
            `${int(c.versionedSessions)} de ${int(c.sessions)} sesiones`,
          )}
        />
      </section>

      {regressions.length > 0 && (
        <section className="notice" role="status" aria-label={tr("Regressions", "Regresiones")}>
          <strong>{tr("Releases that got worse", "Versiones que empeoraron")}</strong>
          <ul>
            {regressions.map(({ platform, release: r }) => (
              <li key={`${platform}/${r.version}`}>
                {unknown(platform)} {r.version}: {tr("crash-free sessions", "sesiones sin fallos")} {pct(r.crashFreeSessions)} (
                {points(r.comparison.sessionsDelta)} {tr(`vs ${r.comparison.baseline}`, `frente a ${r.comparison.baseline}`)}) ·{" "}
                {int(r.buyers.affected)} {tr("buyers affected", "compradores afectados")} · {int(r.newIssues)}{" "}
                {tr("new issues", "incidencias nuevas")}
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.platforms.map((p) => (
        <section className="card" key={p.platform} aria-label={unknown(p.platform)}>
          <div className="card-head">
            <h2>{unknown(p.platform)}</h2>
            <span className="sub">
              {int(p.users)} {tr("users", "usuarios")} · {int(p.sessions)} {tr("sessions", "sesiones")}
              {p.unlinkedFatal > 0 && ` · ${int(p.unlinkedFatal)} ${tr("unlinked fatal reports", "informes fatales sin sesión")}`}
            </span>
            <span className="spacer" />
            <CsvButton
              report={`releases-${p.platform}`}
              title={unknown(p.platform)}
              columns={columns}
              rows={p.releases}
              range={lastDays(days)}
              disabled={loading}
            />
          </div>
          <DataTable rows={p.releases} columns={columns} />
        </section>
      ))}

      <section className="card">
        <div className="card-head">
          <h2>{tr("How these figures are measured", "Cómo se calculan estas cifras")}</h2>
        </div>
        <MetricList
          items={[
            {
              label: tr("Attribution", "Atribución"),
              value: "",
              hint: tr(
                "Sessions, errors and crashes count toward the version and platform that produced them, not the version the user runs today.",
                "Las sesiones, errores y fallos cuentan para la versión y plataforma que los produjo, no para la que usa hoy cada usuario.",
              ),
            },
            {
              label: tr("Adoption", "Adopción"),
              value: "",
              hint: tr(
                "Share of each platform's users whose latest session in the period ran this version.",
                "Porcentaje de usuarios de la plataforma cuya última sesión del periodo usó esta versión.",
              ),
            },
            {
              label: tr("Fatal reports linked to a session", "Informes fatales con sesión"),
              value: pct(c.fatalLinkage),
              hint: tr(
                `${int(c.linkedFatal)} of ${int(c.fatalReports)}. Native crashes collected on the next launch have no session, so they are counted apart and left out of crash-free rates.`,
                `${int(c.linkedFatal)} de ${int(c.fatalReports)}. Los fallos nativos recogidos en el siguiente arranque no tienen sesión: se cuentan aparte y no entran en las tasas sin fallos.`,
              ),
            },
            {
              label: tr("Regression", "Regresión"),
              value: "",
              hint: tr(
                `Crash-free sessions fall at least ${minDrop} points below the closest older version, with ${data.thresholds.minSessions}+ sessions on both and 95% confidence.`,
                `Las sesiones sin fallos caen al menos ${minDrop} puntos frente a la versión anterior más cercana, con ${data.thresholds.minSessions} sesiones o más en ambas y un 95 % de confianza.`,
              ),
            },
            {
              label: tr("Buyers", "Compradores"),
              value: "",
              hint: tr(
                "Users with a paid production purchase. Affected buyers had a crashed session or a fatal report, linked or not, on that version.",
                "Usuarios con una compra pagada en producción. Los afectados tuvieron una sesión con fallo o un informe fatal, con o sin sesión, en esa versión.",
              ),
            },
          ]}
        />
      </section>
    </div>
  );
};
