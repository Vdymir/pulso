import { RefreshCw } from "lucide-react";
import { useId } from "react";
import type { SecurityCheck, SystemReport } from "./api.ts";
import { DataTable, Tile } from "./charts.tsx";
import { date, int, pct } from "./format.ts";
import { useApi } from "./hooks.ts";
import { LevelBadge, levelOf } from "./level.tsx";
import { decimal, tr } from "./locale.ts";

const DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/deploy/#health-and-system-status",
  "https://pulso.vdymirlabs.com/es/docs/deploy/#salud-y-estado-del-sistema",
);

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];
const size = (bytes: number | null) => {
  if (bytes === null) return "—";
  const unit = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${decimal(bytes / 1024 ** unit, unit ? 1 : 0)} ${UNITS[unit]}`;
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

const CheckCard = ({ check }: { check: SecurityCheck }) => {
  const titleId = useId();
  // A check from a newer server still shows, with generic words.
  const advice = Object.hasOwn(ADVICE, check.id) ? ADVICE[check.id]! : null;
  return (
    <article className={`card check check-${levelOf(check)}`} aria-labelledby={titleId}>
      <div className="check-head">
        <LevelBadge level={levelOf(check)} />
        <h3 id={titleId}>{advice?.title ?? tr(`Check “${check.id}”`, `Comprobación «${check.id}»`)}</h3>
      </div>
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
    </article>
  );
};

const diskHint = ({ diskFreeBytes, diskTotalBytes }: SystemReport["database"]) =>
  diskFreeBytes === null || !diskTotalBytes
    ? tr("Could not be read", "No se pudo leer")
    : tr(
        `${pct(diskFreeBytes / diskTotalBytes)} of ${size(diskTotalBytes)}`,
        `${pct(diskFreeBytes / diskTotalBytes)} de ${size(diskTotalBytes)}`,
      );

const Report = ({ report }: { report: SystemReport }) => {
  const { database, checks } = report;
  const open = checks.filter((c) => levelOf(c) !== "ok");
  return (
    <>
      {open.length > 0 ? (
        <ul className="checks">
          {open.map((c) => (
            <li key={c.id}>
              <CheckCard check={c} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="security-summary">
          {checks.length
            ? tr("No storage problems found.", "No se han encontrado problemas de almacenamiento.")
            : tr("Disk space could not be checked.", "No se pudo comprobar el espacio en disco.")}
        </p>
      )}
      <div className="grid tiles">
        <Tile label={tr("Pulso version", "Versión de Pulso")} value={report.version} hint={`Bun ${report.bunVersion}`} />
        <Tile label={tr("Running since", "En marcha desde")} value={date(report.startedAt)} />
        <Tile label={tr("Database", "Base de datos")} value={size(database.sizeBytes)} />
        <Tile label="WAL" value={size(database.walBytes)} />
        <Tile
          label={tr("Reusable space", "Espacio reutilizable")}
          value={size(database.freeBytes)}
          hint={tr("Free pages inside the database", "Páginas libres dentro de la base")}
        />
        <Tile label={tr("Free disk", "Disco libre")} value={size(database.diskFreeBytes)} hint={diskHint(database)} />
      </div>
      <section className="card">
        <div className="card-head">
          <h3>{tr("Events received", "Eventos recibidos")}</h3>
        </div>
        {report.apps.length ? (
          <DataTable
            rows={report.apps}
            columns={[
              { key: "app", label: "App", render: (a) => <a href={`#/apps/${encodeURIComponent(a.id)}/overview`}>{a.name}</a> },
              { key: "day", label: tr("Last 24 hours", "Últimas 24 horas"), num: true, render: (a) => int(a.events24h) },
              { key: "week", label: tr("Last 7 days", "Últimos 7 días"), num: true, render: (a) => int(a.events7d) },
            ]}
          />
        ) : (
          <div className="empty">{tr("No apps yet", "Todavía no hay apps")}</div>
        )}
      </section>
    </>
  );
};

/** What this server runs, how much it stores and how much room is left. */
export const SystemStatus = () => {
  const { data, error, loading, reload } = useApi<SystemReport>("/api/system");
  return (
    <section className="stack" aria-labelledby="security-system">
      <div className="row">
        <h2 id="security-system" tabIndex={-1}>
          {tr("System", "Sistema")}
        </h2>
        <span className="spacer" />
        <p className="muted small security-status" role="status">
          {loading
            ? tr("Checking…", "Comprobando…")
            : data
              ? tr(`Checked at ${date(data.checkedAt)}`, `Comprobado el ${date(data.checkedAt)}`)
              : ""}
        </p>
        <button
          type="button"
          className="with-icon"
          aria-disabled={loading || undefined}
          onClick={() => {
            if (!loading) reload();
          }}
        >
          <RefreshCw size={16} aria-hidden="true" />
          {tr("Check again", "Volver a comprobar")}
        </button>
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && <div className="card empty">{tr("Loading…", "Cargando…")}</div>
      ) : (
        <div className={`stack${loading ? " loading" : ""}`}>
          <Report report={data} />
        </div>
      )}
    </section>
  );
};
