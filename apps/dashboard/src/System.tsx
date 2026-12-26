import "./styles/setup.css";
import { type ReactNode, useId } from "react";
import type { SecurityCheck, SystemReport } from "./api.ts";
import { DataTable } from "./charts.tsx";
import { date, int, pct } from "./format.ts";
import { useApi } from "./hooks.ts";
import { LevelBadge, levelOf } from "./level.tsx";
import { decimal, locale, tr } from "./locale.ts";
import { Facts, Loading, Readings, Section } from "./section.tsx";
import { clock } from "./preferences.ts";

const DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/deploy/#health-and-system-status",
  "https://pulso.vdymirlabs.com/es/docs/deploy/#salud-y-estado-del-sistema",
);

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];
/** A size in the largest unit that fits. The number never wraps away from its unit. */
const size = (bytes: number | null) => {
  if (bytes === null) return "—";
  const unit = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${decimal(bytes / 1024 ** unit, unit ? 1 : 0)}\u00a0${UNITS[unit]}`;
};

/** The dashboard owns the words of each check the server reports. */
const ADVICE: Record<string, { title: string; why: string; fix: string }> = {
  disk_space: {
    title: tr("The disk of the database is running out of space", "Al disco de la base de datos le queda poco espacio"),
    why: tr(
      "SQLite writes new data to its WAL file before moving it into the database. With a full disk, Pulso stops accepting events.",
      "SQLite escribe los datos nuevos en su archivo WAL antes de pasarlos a la base. Con el disco lleno, Pulso deja de aceptar eventos.",
    ),
    fix: tr(
      "Grow the volume, delete files that do not belong to Pulso or shorten the retention periods in each app's Privacy section.",
      "Amplía el volumen, borra archivos ajenos a Pulso o acorta los plazos de conservación en la sección Privacidad de cada app.",
    ),
  },
  wal_size: {
    title: tr("The write-ahead log is very large", "El archivo WAL es muy grande"),
    why: tr(
      "The WAL normally stays small or is reused. A very large one takes disk space and can mean something keeps the database open for reading.",
      "El WAL suele mantenerse pequeño o reutilizarse. Uno muy grande ocupa disco y puede indicar que algo mantiene la base abierta en lectura.",
    ),
    fix: tr(
      "Stop other programs that read the database, such as backup or inspection tools, and restart Pulso.",
      "Detén otros programas que lean la base, como herramientas de copia o de inspección, y reinicia Pulso.",
    ),
  },
};

/** One check of the server: how serious it is, what is wrong and how to fix it. Security uses it too. */
export const CheckItem = ({ check, title, children }: { check: SecurityCheck; title: string; children?: ReactNode }) => {
  const titleId = useId();
  return (
    <article className="set-check" aria-labelledby={titleId}>
      <LevelBadge level={levelOf(check)} />
      <div>
        <h3 id={titleId}>{title}</h3>
        {children}
      </div>
    </article>
  );
};

/** When the shown checks ran, and the button that runs them again. */
export const checkedAt = (loading: boolean, at: string | null) => (
  <span role="status">{loading ? tr("Checking…", "Comprobando…") : at ? tr(`Checked at ${at}`, `Comprobado el ${at}`) : ""}</span>
);
export const CheckAgain = ({ loading, reload }: { loading: boolean; reload: () => void }) => (
  <button
    type="button"
    aria-disabled={loading || undefined}
    onClick={() => {
      if (!loading) reload();
    }}
  >
    {tr("Check again", "Volver a comprobar")}
  </button>
);

const StorageCheck = ({ check }: { check: SecurityCheck }) => {
  // A check from a newer server still shows, with generic words.
  const advice = Object.hasOwn(ADVICE, check.id) ? ADVICE[check.id]! : null;
  return (
    <CheckItem check={check} title={advice?.title ?? tr(`Check “${check.id}”`, `Comprobación «${check.id}»`)}>
      {advice && (
        <>
          <p>{advice.why}</p>
          <p>
            <strong>{tr("How to fix it:", "Cómo resolverlo:")}</strong> {advice.fix}
          </p>
        </>
      )}
      <p>
        <a href={DOCS} target="_blank" rel="noopener noreferrer">
          {tr("Deployment guide", "Guía de despliegue")}
          <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en una pestaña nueva)")}</span>
        </a>
      </p>
    </CheckItem>
  );
};

const diskHint = ({ diskFreeBytes, diskTotalBytes }: SystemReport["database"]) =>
  diskFreeBytes === null || !diskTotalBytes
    ? tr("Could not be read", "No se pudo leer")
    : tr(
        `${pct(diskFreeBytes / diskTotalBytes)} of ${size(diskTotalBytes)}`,
        `${pct(diskFreeBytes / diskTotalBytes)} de ${size(diskTotalBytes)}`,
      );

const Storage = ({ checks }: { checks: SecurityCheck[] }) => {
  const open = checks.filter((c) => levelOf(c) !== "ok");
  if (open.length === 0)
    return (
      <p>
        {checks.length
          ? tr("No storage problems found.", "No se han encontrado problemas de almacenamiento.")
          : tr("Disk space could not be checked.", "No se pudo comprobar el espacio en disco.")}
      </p>
    );
  return (
    <ul className="set-checks">
      {open.map((c) => (
        <li key={c.id}>
          <StorageCheck check={c} />
        </li>
      ))}
    </ul>
  );
};

const Figures = ({ report }: { report: SystemReport }) => {
  const { database } = report;
  const started = new Date(report.startedAt);
  return (
    <>
      <Readings
        items={[
          { label: tr("Pulso version", "Versión de Pulso"), value: report.version, note: `Bun ${report.bunVersion}` },
          {
            label: tr("Running since", "En marcha desde"),
            value: started.toLocaleDateString(locale, { dateStyle: "medium" }),
            note: started.toLocaleTimeString(locale, { timeStyle: "short", ...clock() }),
          },
          { label: tr("Database", "Base de datos"), value: size(database.sizeBytes) },
          { label: tr("Free disk", "Disco libre"), value: size(database.diskFreeBytes), note: diskHint(database) },
        ]}
      />
      <Facts
        items={[
          { label: "WAL", value: size(database.walBytes) },
          {
            label: tr("Reusable space inside the database", "Espacio reutilizable dentro de la base"),
            value: size(database.freeBytes),
          },
        ]}
      />
    </>
  );
};

/** A row per app, with a bar for its week so the busiest one stands out. */
const EventsReceived = ({ apps }: { apps: SystemReport["apps"] }) => {
  const top = Math.max(...apps.map((a) => a.events7d), 1);
  return (
    <Section title={tr("Events received", "Eventos recibidos")}>
      {apps.length ? (
        <DataTable
          rows={apps}
          columns={[
            {
              key: "app",
              label: "App",
              render: (a) => (
                <a className="set-link" href={`#/apps/${encodeURIComponent(a.id)}/overview`}>
                  {a.name}
                </a>
              ),
            },
            { key: "day", label: tr("Last 24 hours", "Últimas 24 horas"), num: true, render: (a) => int(a.events24h) },
            { key: "week", label: tr("Last 7 days", "Últimos 7 días"), num: true, render: (a) => int(a.events7d) },
            {
              key: "bar",
              label: "",
              render: (a) => (
                <span className="bar-track set-share" aria-hidden="true">
                  <span className="bar" style={{ width: `${(a.events7d / top) * 100}%` }} />
                </span>
              ),
            },
          ]}
        />
      ) : (
        <p className="empty">{tr("No apps yet", "Todavía no hay apps")}</p>
      )}
    </Section>
  );
};

/** What this server runs, how much it stores and how much room is left. */
export const SystemStatus = () => {
  const { data, error, loading, reload } = useApi<SystemReport>("/api/system");
  return (
    <>
      <Section
        id="security-system"
        title={tr("System", "Sistema")}
        note={checkedAt(loading, data ? date(data.checkedAt) : null)}
        tools={<CheckAgain loading={loading} reload={reload} />}
      >
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {!data && !error && <Loading height={56} />}
        {data && (
          <div className={`set-system${loading ? " loading" : ""}`}>
            <Storage checks={data.checks} />
            <Figures report={data} />
          </div>
        )}
      </Section>
      {data && <EventsReceived apps={data.apps} />}
    </>
  );
};
