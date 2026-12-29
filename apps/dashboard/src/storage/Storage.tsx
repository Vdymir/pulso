// The space that both files take, how fast they grow, what is left and what takes it. A part of the page of the system.
import { useState } from "react";
import type { StoragePace, StorageReport, StorageShare, StorageStatus, StorageVolume, DaysLeft } from "../api.ts";
import { type Column, DataTable, LineChart, slot } from "../charts.tsx";
import { isoDay } from "../csv.ts";
import { counted, date, int, pct, shortDay, size } from "../format.ts";
import { useApi } from "../hooks.ts";
import { Level } from "../level.tsx";
import { tr } from "../locale.ts";
import { Facts, Loading, Section } from "../section.tsx";
import { STORAGE_DOCS } from "./advice.ts";

const StageOf = ({ disk: { stages, database, telemetry } }: { disk: StorageStatus["disk"] }) => {
  if (stages.apps === "full")
    return (
      <Level level="act">
        {tr(
          "There is no space. The apps keep what they could not send and try again.",
          "No queda espacio. Las apps guardan lo que no pudieron enviar y lo intentan de nuevo.",
        )}
      </Level>
    );
  if (stages.telemetry === "full" || stages.telemetry === "telemetry_off")
    return (
      <Level level="act">
        {tr(
          "There is little space. Traces and logs of the backends are not stored. The apps can still send.",
          "Queda poco espacio. No se guardan trazas ni registros de los backends. Las apps aún pueden enviar.",
        )}
      </Level>
    );
  if (stages.telemetry === "errors_only" || stages.apps !== "ok")
    return (
      <Level level="watch">
        {tr(
          "The space is running low. Of the logs of the backends only errors are stored.",
          "El espacio se está acabando. De los registros de los backends solo se guardan los errores.",
        )}
      </Level>
    );
  if (!database && !telemetry)
    return <Level level="quiet">{tr("The free space could not be read.", "No se pudo leer el espacio libre.")}</Level>;
  return <Level level="ok">{tr("There is room for everything.", "Hay sitio para todo.")}</Level>;
};

const perDay = (bytes: number) => `${bytes < 0 ? "−" : ""}${size(Math.abs(bytes))}`;
const paceText = (pace: StoragePace | null) => {
  if (!pace) return tr("Not known yet: it needs 3 days", "Aún no se sabe: hacen falta 3 días");
  const [low, high] = [perDay(pace.low), perDay(pace.high)];
  return low === high ? tr(`${high} a day`, `${high} al día`) : tr(`${low} to ${high} a day`, `De ${low} a ${high} al día`);
};
const FAR = 730;
const leftText = (left: DaysLeft | null, pace: StoragePace | null) => {
  if (!left)
    return pace
      ? tr("It is not growing", "No está creciendo")
      : tr("Not known yet: it needs 3 days", "Aún no se sabe: hacen falta 3 días");
  if (left.atLeast > FAR) return tr("More than 2 years", "Más de 2 años");
  const least = counted(left.atLeast, tr("day", "día"), tr("days", "días"));
  if (left.atMost === null || left.atMost > FAR) return tr(`${least} or more`, `${least} o más`);
  return left.atMost === left.atLeast
    ? tr(`About ${least}`, `Unos ${int(left.atLeast)} días`)
    : tr(`${int(left.atLeast)} to ${int(left.atMost)} days`, `De ${int(left.atLeast)} a ${int(left.atMost)} días`);
};
const freeText = (volume: StorageVolume | null) =>
  volume
    ? tr(
        `${size(volume.freeBytes)} of ${size(volume.totalBytes)} (${pct(volume.totalBytes ? volume.freeBytes / volume.totalBytes : 0)})`,
        `${size(volume.freeBytes)} de ${size(volume.totalBytes)} (${pct(volume.totalBytes ? volume.freeBytes / volume.totalBytes : 0)})`,
      )
    : tr("Could not be read", "No se pudo leer");

type Day = StorageStatus["days"][number];
const DAYS: Column<Day>[] = [
  { key: "day", label: tr("Day (UTC)", "Día (UTC)"), render: (d) => shortDay(isoDay(d.day)) },
  { key: "database", label: tr("Database", "Base de datos"), num: true, render: (d) => size(d.databaseBytes) },
  { key: "telemetry", label: tr("Traces and logs", "Trazas y registros"), num: true, render: (d) => size(d.telemetryBytes) },
];

const Space = ({ status }: { status: StorageStatus }) => {
  const { disk, telemetry, database, growth, daysLeft, days } = status;
  const volumes = disk.shared
    ? [{ label: tr("Free for both files", "Libre para ambos archivos"), volume: disk.database }]
    : [
        { label: tr("Free for the database", "Libre para la base de datos"), volume: disk.database },
        { label: tr("Free for traces and logs", "Libre para trazas y registros"), volume: disk.telemetry },
      ];
  return (
    <Section
      title={tr("Space", "Espacio")}
      note={
        disk.shared
          ? tr("Both files are on the same disk", "Ambos archivos están en el mismo disco")
          : tr("Each file is on its own disk", "Cada archivo está en su propio disco")
      }
      table={days.length > 1 ? <DataTable rows={days.toReversed()} columns={DAYS} /> : undefined}
    >
      <p>
        <StageOf disk={disk} />{" "}
        <a href={STORAGE_DOCS} target="_blank" rel="noopener noreferrer">
          {tr("What stops first, and how to change it", "Qué se detiene antes, y cómo cambiarlo")}
          <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en una pestaña nueva)")}</span>
        </a>
      </p>
      {disk.refusing && (
        <p>
          {tr(
            `Since ${date(disk.refusing.since)}, requests that have to come again: ${int(disk.refusing.requests)}.`,
            `Desde el ${date(disk.refusing.since)}, peticiones que tienen que volver a enviarse: ${int(disk.refusing.requests)}.`,
          )}
        </p>
      )}
      {!disk.refusing && disk.lastRefused && (
        <p>
          {tr(
            `There was no space from ${date(disk.lastRefused.from)} to ${date(disk.lastRefused.to)}. Requests that had to come again: ${int(disk.lastRefused.requests)}.`,
            `No hubo espacio del ${date(disk.lastRefused.from)} al ${date(disk.lastRefused.to)}. Peticiones que tuvieron que volver a enviarse: ${int(disk.lastRefused.requests)}.`,
          )}
        </p>
      )}
      <Facts
        items={[
          { label: tr("Data in the database", "Datos en la base"), value: size(database.usedBytes) },
          { label: tr("Traces and logs of backends", "Trazas y registros de backends"), value: size(telemetry.usedBytes) },
          { label: tr("Their file", "Su archivo"), value: `${size(telemetry.sizeBytes)} + ${size(telemetry.walBytes)} WAL` },
          ...volumes
            .flatMap(({ label, volume }) => [
              { label, value: freeText(volume) },
              ...(volume ? [{ label: tr("Always kept free", "Siempre se deja libre"), value: size(volume.reserveBytes) }] : []),
            ])
            .filter((item, i, all) => all.findIndex((other) => other.label === item.label) === i),
          { label: tr("The database grows", "La base crece"), value: paceText(growth.database) },
          { label: tr("Traces and logs grow", "Las trazas y los registros crecen"), value: paceText(growth.telemetry) },
          ...(disk.shared
            ? [{ label: tr("Room for", "Queda sitio para"), value: leftText(daysLeft.database, growth.database) }]
            : [
                { label: tr("Room for the database", "Sitio para la base"), value: leftText(daysLeft.database, growth.database) },
                {
                  label: tr("Room for traces and logs", "Sitio para trazas y registros"),
                  value: leftText(daysLeft.telemetry, growth.telemetry),
                },
              ]),
        ]}
      />
      {days.length > 1 && (
        <LineChart
          data={days.map((d) => ({ ...d, day: isoDay(d.day) }))}
          series={[
            { key: "databaseBytes", label: tr("Database", "Base de datos"), color: slot(0) },
            { key: "telemetryBytes", label: tr("Traces and logs", "Trazas y registros"), color: slot(1) },
          ]}
          format={size}
        />
      )}
    </Section>
  );
};

const KINDS: Record<string, string> = {
  events: tr("Events and screens", "Eventos y pantallas"),
  sessions: tr("Sessions", "Sesiones"),
  performance: tr("Performance", "Rendimiento"),
  errors: tr("Errors and issues", "Errores e incidencias"),
  feedback: tr("Feedback and surveys", "Comentarios y encuestas"),
  people: tr("People", "Personas"),
  revenue: tr("Revenue", "Ingresos"),
  debug_files: tr("Debug files and source maps", "Archivos de depuración y source maps"),
  monitors: tr("Service monitors", "Monitores de servicios"),
  other: tr("Everything else", "Todo lo demás"),
  spans: tr("Traces of backends", "Trazas de backends"),
  logs: tr("Logs of backends", "Registros de backends"),
};
const kindName = (kind: string) => (Object.hasOwn(KINDS, kind) ? KINDS[kind]! : kind);
const NO_APP = tr("Of no app", "De ninguna app");

type Row = { id: string; name: string; bytes: number; rows: number };
const columnsOf = (label: string): Column<Row>[] => [
  { key: "name", label, render: (r) => r.name },
  { key: "bytes", label: tr("Space, about", "Espacio, aproximado"), num: true, render: (r) => size(r.bytes) },
  { key: "rows", label: tr("Rows", "Filas"), num: true, render: (r) => int(r.rows) },
];
/** The same figures by app instead of by kind. */
const byApp = (shares: StorageShare[]): Row[] => {
  const apps = new Map<string, Row>();
  for (const app of shares.flatMap((s) => s.apps)) {
    const id = app.id ?? "";
    const before = apps.get(id);
    apps.set(id, {
      id,
      name: app.name ?? NO_APP,
      bytes: app.bytes + (before?.bytes ?? 0),
      rows: app.rows + (before?.rows ?? 0),
    });
  }
  return [...apps.values()].sort((a, b) => b.bytes - a.bytes);
};

/** It reads every table, so it waits until somebody asks. */
const Breakdown = () => {
  const [asked, setAsked] = useState(false);
  const { data, error, loading, reload } = useApi<StorageReport>(asked ? "/api/system/storage" : null);
  const shares = data ? [...data.database, ...(data.telemetry ?? [])].sort((a, b) => b.bytes - a.bytes) : [];
  return (
    <Section
      title={tr("What takes the space", "Qué ocupa el espacio")}
      note={tr(
        "By kind of data and by app. Estimates, from a sample of the rows",
        "Por tipo de dato y por app. Son estimaciones, a partir de una muestra de las filas",
      )}
      tools={
        <button
          type="button"
          aria-disabled={loading || undefined}
          onClick={() => {
            if (!asked) setAsked(true);
            else if (!loading) reload();
          }}
        >
          {data || error ? tr("Work it out again", "Calcular de nuevo") : tr("Work it out", "Calcular")}
        </button>
      }
    >
      {!asked && (
        <p>
          {tr(
            "Pulso counts every row for this, which can take a while with a lot of data. The apps can send meanwhile.",
            "Para esto Pulso cuenta todas las filas, y con muchos datos puede tardar. Mientras tanto las apps pueden enviar.",
          )}
        </p>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {asked && !data && !error && <Loading rows={4} />}
      {data && (
        <div className={`set-system${loading ? " loading" : ""}`}>
          {data.telemetry === null && (
            <p>
              {tr(
                "Without the traces and logs of the backends, whose file cannot be read now.",
                "Sin las trazas ni los registros de los backends, cuyo archivo no se puede leer ahora.",
              )}
            </p>
          )}
          <DataTable
            rows={shares.map((s) => ({ id: s.kind, name: kindName(s.kind), bytes: s.bytes, rows: s.rows }))}
            columns={columnsOf(tr("Kind of data", "Tipo de dato"))}
          />
          <DataTable rows={byApp(shares)} columns={columnsOf("App")} limit={20} />
        </div>
      )}
    </Section>
  );
};

export const StorageSections = ({ status }: { status: StorageStatus }) => (
  <>
    <Space status={status} />
    <Breakdown />
  </>
);
