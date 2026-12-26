import { useState } from "react";
import type { AppInfo, Performance, PerformanceComparison, PerformanceReleases } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { isoTime, lastDays } from "../csv.ts";
import { counted, int, ms, pct, platformName } from "../format.ts";
import { useApi } from "../hooks.ts";
import { LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";

const VERDICTS: Record<PerformanceComparison["verdict"], string> = {
  regressed: tr("Slower", "Más lenta"),
  improved: tr("Faster", "Más rápida"),
  stable: tr("Stable", "Estable"),
  insufficient: tr("Not enough data", "Datos insuficientes"),
  incomparable: tr("Not comparable", "No comparable"),
  baseline: tr("Baseline", "Referencia"),
};

/** What an app start counts from. A newer server may send one this list does not have. */
const SOURCES: Record<string, string> = {
  process: tr("process start", "inicio del proceso"),
  sdk_init: tr("SDK start", "inicio del SDK"),
  navigation: tr("page navigation", "navegación de la página"),
  custom: tr("a time the app set", "un momento que fijó la app"),
};

type Release = PerformanceReleases["platforms"][number]["releases"][number];
/** One line of the table: a version, or an over-the-air update of the version above it. */
type Line = Omit<Release, "updates"> & { platform: string; updateId: string | null };

/** Every version of every platform, each followed by its updates. */
export const linesOf = (data: PerformanceReleases): Line[] =>
  data.platforms.flatMap(({ platform, releases }) =>
    releases.flatMap(({ updates, ...release }) => [
      { ...release, platform, updateId: null },
      ...updates.map((update) => ({ ...update, version: release.version, platform })),
    ]),
  );

const versionName = (version: string) => (version === "unknown" ? tr("Unknown", "Desconocida") : version);
const short = (id: string | null, updateId: string | null) => (updateId === null ? id : (id?.slice(0, 8) ?? null));
const change = (value: number | null) =>
  value === null ? "—" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${pct(Math.abs(value))}`;

const columns: Column<Line>[] = [
  {
    key: "v",
    label: tr("Version", "Versión"),
    render: (r) =>
      r.updateId === null ? (
        <span className="two">
          <strong>{versionName(r.version)}</strong>
          <span className="sub">{platformName(r.platform)}</span>
        </span>
      ) : (
        <span className="two" title={r.updateId}>
          <span>
            {tr("Update", "Update")} <code>{short(r.updateId, r.updateId)}</code>
          </span>
          <span className="sub">{tr(`of ${r.version}`, `de la ${r.version}`)}</span>
        </span>
      ),
    value: (r) => versionName(r.version),
    extra: [
      { label: tr("Update", "Update"), value: (r) => r.updateId },
      { label: tr("Platform", "Plataforma"), value: (r) => platformName(r.platform) },
    ],
  },
  {
    key: "u",
    label: tr("Users", "Usuarios"),
    num: true,
    render: (r) => (
      <span className="two">
        {int(r.users)}
        <span className="sub">{counted(r.samples, tr("sample", "muestra"), tr("samples", "muestras"))}</span>
      </span>
    ),
    value: (r) => r.users,
    extra: [{ label: tr("Samples", "Muestras"), value: (r) => r.samples }],
  },
  ...(["p50", "p75", "p95"] as const).map((p): Column<Line> => ({
    key: p,
    label: p,
    num: true,
    render: (r) => ms(r[p]),
    csvLabel: `${p} (ms)`,
    value: (r) => r[p],
  })),
  {
    key: "d",
    label: tr("Change in p75", "Cambio del p75"),
    num: true,
    render: (r) => change(r.comparison.change),
    csvLabel: ratioHeader(tr("Change in p75", "Cambio del p75")),
    value: (r) => r.comparison.change,
  },
  {
    key: "j",
    label: tr("Verdict", "Veredicto"),
    render: ({ updateId, comparison: { verdict, baseline } }) => (
      <span className="two">
        {verdict === "regressed" ? (
          <span className="status act">
            <LevelIcon level="act" size={12} />
            {VERDICTS[verdict]}
          </span>
        ) : (
          <span>{VERDICTS[verdict]}</span>
        )}
        {baseline && (
          <span className="sub">{tr(`vs ${short(baseline, updateId)}`, `frente a ${short(baseline, updateId)}`)}</span>
        )}
      </span>
    ),
    value: (r) => VERDICTS[r.comparison.verdict],
    extra: [
      { label: tr("Compared with", "Comparada con"), value: (r) => r.comparison.baseline },
      { label: tr("Counts from", "Cuenta desde"), value: (r) => r.source && (SOURCES[r.source] ?? r.source) },
      { label: tr("Last seen", "Visto por última vez"), value: (r) => isoTime(r.lastSeen) },
    ],
  },
];

/** One time measurement compared across versions, to see which release made the app slower. */
export const PerformanceReleasesSection = ({
  app,
  days,
  metrics,
}: {
  app: AppInfo;
  days: number;
  metrics: Performance["metrics"];
}) => {
  const names = metrics.filter((m) => m.unit === "ms").map((m) => m.name);
  const [chosen, setChosen] = useState<string | null>(null);
  const metric = chosen !== null && names.includes(chosen) ? chosen : names.includes("app.start") ? "app.start" : names[0];
  const {
    data: loaded,
    error,
    loading,
    reload,
  } = useApi<PerformanceReleases>(
    metric === undefined ? null : `/api/apps/${app.id}/performance/releases?days=${days}&name=${encodeURIComponent(metric)}`,
  );
  if (metric === undefined) return null;
  // While another measurement loads, the last answer is still the one before.
  const data = loaded?.metric === metric ? loaded : null;
  const lines = data ? linesOf(data) : [];
  const sources = [...new Set(lines.map((x) => x.source))].filter((x) => x !== null);
  const title = tr("By version", "Por versión");
  return (
    <Section
      title={title}
      note={tr("Each version against the one before it", "Cada versión frente a la anterior")}
      tools={
        <>
          <select value={metric} aria-label={tr("Measurement", "Medida")} onChange={(e) => setChosen(e.target.value)}>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <CsvButton
            report={`performance-versions-${metric}`}
            title={`${title}, ${metric}`}
            columns={columns}
            rows={lines}
            range={lastDays(days)}
            disabled={loading || !data}
          />
        </>
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!data ? (
        !error && <Loading rows={3} height={58} />
      ) : (
        <div className={loading ? "loading" : undefined}>
          <DataTable rows={lines} columns={columns} limit={10} />
          {lines.length > 0 && (
            <p className="sub performance-note">
              {tr(
                `Slower means the p75 grew at least ${Math.round(data.thresholds.minChange * 100)}% and significantly more users are slow, with ${data.thresholds.minUsers} or more users on both sides.`,
                `Más lenta quiere decir que el p75 subió al menos un ${Math.round(data.thresholds.minChange * 100)} % y hay bastantes más usuarios lentos de lo que explica el azar, con ${data.thresholds.minUsers} usuarios o más en ambas.`,
              )}
              {sources.length > 1 &&
                ` ${tr(
                  "Some versions measure the start from a different moment, so they are not compared with each other.",
                  "Algunas versiones miden el arranque desde otro momento, así que no se comparan entre sí.",
                )}`}
              {data.sampled &&
                ` ${tr(
                  "The period has too many samples, so only the newest ones count.",
                  "El periodo tiene demasiadas muestras, así que solo cuentan las más recientes.",
                )}`}
            </p>
          )}
        </div>
      )}
    </Section>
  );
};
