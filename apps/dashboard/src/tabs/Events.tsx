import "../styles/explore.css";
import { useEffect, useState } from "react";
import type { EventDetail, EventStat } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { BarList, type Column, DataTable } from "../charts.tsx";
import { CsvButton } from "../CsvButton.tsx";
import { isoTime, lastDays, spanOf } from "../csv.ts";
import { reservedEvent } from "../definitions.tsx";
import { ago, compact, counted, int } from "../format.ts";
import { useApi, useExtra, useReleases } from "../hooks.ts";
import { tr } from "../locale.ts";
import { daysToCompare, splitDaily } from "../period.ts";
import { Recorder } from "../recorder.tsx";
import { Change, Loading, Section, useCompared } from "../section.tsx";

type Day = EventDetail["daily"][number];
const isDetail = (x: unknown): x is EventDetail => Array.isArray((x as EventDetail | null)?.daily);
const times = (rows: Day[]) => rows.reduce((total, row) => total + row.count, 0);

const Problem = ({ children, retry }: { children: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {children}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const dayColumns: Column<Day>[] = [
  { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
  { key: "c", label: tr("Count", "Veces"), num: true, render: (r) => int(r.count), value: (r) => r.count },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
];

const Detail = ({ appId, name, days }: { appId: string; name: string; days: number }) => {
  // The first property, until someone picks another one.
  const [prop, setProp] = useState("");
  const path = `/api/apps/${appId}/events/${encodeURIComponent(name)}`;
  const { data, error, loading, reload } = useApi<EventDetail>(
    `${path}?days=${days}${prop ? `&prop=${encodeURIComponent(prop)}` : ""}`,
  );
  const first = data?.props[0];
  useEffect(() => {
    if (first) setProp((current) => current || first);
  }, [first]);

  // The days on screen, which lag behind the range while a new one loads.
  const shown = data?.daily.length ?? 0;
  const releases = useReleases(appId, shown || null);
  const longer = useExtra(shown ? `${path}?days=${daysToCompare(shown)}` : null, isDetail).data;
  const split = longer && splitDaily(longer.daily, shown, (d) => d.count > 0);
  const compared = split?.comparable ? { now: times(split.recent), before: times(split.earlier) } : null;
  useCompared(compared !== null);

  const reserved = reservedEvent(name);
  const head = (
    <div className="explore-intro">
      <a className="explore-back" href={`#/apps/${appId}/events`}>
        {tr("← All events", "← Todos los eventos")}
      </a>
      <h2 className="explore-title explore-code">{name}</h2>
      {reserved && <p className="explore-lead">{reserved}</p>}
      {reserved && name !== "campaign_open" && (
        <p className="sub explore-prose">
          {tr(
            "Pulso filters properties on track events with this name even when autocapture is off. Screens are unaffected. Use a different event name for custom properties.",
            "Pulso filtra las propiedades de los eventos track con este nombre incluso si la captura automática está desactivada. No afecta a las pantallas. Usa otro nombre para tus propiedades personalizadas.",
          )}
        </p>
      )}
    </div>
  );
  const title = tr("Occurrences", "Ocurrencias");
  if (error)
    return (
      <>
        {head}
        <Problem retry={reload}>{error}</Problem>
      </>
    );
  if (!data)
    return (
      <>
        {head}
        <Section title={title}>
          <Loading rows={1} height={124} />
        </Section>
      </>
    );

  const range = spanOf(data.daily);
  const breakdown = tr("Breakdown by property", "Desglose por propiedad");
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      {head}
      <Section
        title={title}
        note={tr("per day", "por día")}
        table={data.daily.length > 0 && <DataTable rows={data.daily.toReversed()} columns={dayColumns} />}
        tools={
          <CsvButton
            report={`event-${name}`}
            title={title}
            columns={dayColumns}
            rows={data.daily}
            range={range}
            disabled={loading}
          />
        }
      >
        {data.daily.length === 0 ? (
          <p className="empty">{tr("Not seen in this period.", "No se ha visto en este periodo.")}</p>
        ) : (
          <Recorder
            days={data.daily.map((d) => d.day)}
            channels={[
              {
                name: tr("Times sent", "Veces enviado"),
                values: data.daily.map((d) => d.count),
                before: split?.before.map((d) => d && d.count),
                format: int,
                reading: compact(times(data.daily)),
                change: <Change now={compared?.now} before={compared?.before} days={shown} />,
                height: 120,
              },
            ]}
            releases={releases.flags}
            label={tr(`${name} per day`, `${name} por día`)}
          />
        )}
      </Section>
      <Section
        title={breakdown}
        tools={
          <>
            {data.props.length > 0 && (
              <select
                className="explore-tool-select"
                value={prop}
                onChange={(e) => setProp(e.target.value)}
                aria-label={tr("Property", "Propiedad")}
              >
                {data.props.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}
            {prop && (
              <CsvButton
                report={`event-${name}-${prop}`}
                title={breakdown}
                rows={data.values}
                range={range}
                disabled={loading}
                columns={[
                  {
                    key: "v",
                    label: prop,
                    render: (r) => String(r.value),
                    // A numeric property stays a number; text is escaped like any other client string.
                    value: (r) => (typeof r.value === "number" ? r.value : String(r.value)),
                  },
                  { key: "c", label: tr("Count", "Veces"), render: (r) => int(r.count), value: (r) => r.count },
                  { key: "u", label: tr("Users", "Usuarios"), render: (r) => int(r.users), value: (r) => r.users },
                ]}
              />
            )}
          </>
        }
      >
        {data.props.length === 0 ? (
          <p className="empty">{tr("This event has no properties", "Este evento no tiene propiedades")}</p>
        ) : (
          <BarList
            rows={data.values}
            label={(r) => String(r.value)}
            value={(r) => r.count}
            format={int}
            detail={(r) => counted(r.users, tr("user", "usuario"), tr("users", "usuarios"))}
          />
        )}
      </Section>
    </div>
  );
};

/** The columns of a list of events. `most` is the count that fills the bar. */
const statColumns = (href: (name: string) => string, most: number, mono: boolean): Column<EventStat>[] => [
  {
    key: "n",
    label: tr("Name", "Nombre"),
    value: (r) => r.name,
    render: (r) => {
      const description = mono && reservedEvent(r.name);
      return (
        <>
          <a className="go" href={href(r.name)}>
            {mono ? <code>{r.name}</code> : r.name}
          </a>
          {description && <span className="explore-detail">{description}</span>}
        </>
      );
    },
  },
  {
    key: "c",
    label: tr("Count", "Veces"),
    num: true,
    value: (r) => r.count,
    render: (r) => (
      <span className="explore-amount">
        {int(r.count)}
        <span className="bar-track">
          <span className="bar" style={{ width: `${Math.max((r.count / Math.max(most, 1)) * 100, 1)}%` }} />
        </span>
      </span>
    ),
  },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
  { key: "l", label: tr("Last seen", "Último"), num: true, render: (r) => ago(r.last_seen), value: (r) => isoTime(r.last_seen) },
];

export const EventsTab = ({ app, days, sub }: TabProps) => {
  const { data, error, loading, reload } = useApi<{ track: EventStat[]; screen: EventStat[] }>(
    sub[0] ? null : `/api/apps/${app.id}/events?days=${days}`,
  );
  if (sub[0]) return <Detail key={sub[0]} appId={app.id} name={sub[0]} days={days} />;
  if (error) return <Problem retry={reload}>{error}</Problem>;
  const groups = [
    {
      report: "events",
      title: tr("Events", "Eventos"),
      note: tr("What people do in the app", "Lo que se hace en la app"),
      rows: data?.track,
      empty: tr(
        "No events in this period. Your app records one each time it calls track().",
        "Sin eventos en este periodo. Tu app registra uno cada vez que llama a track().",
      ),
    },
    {
      report: "screens",
      title: tr("Screens", "Pantallas"),
      note: tr("What they see", "Lo que se ve"),
      rows: data?.screen,
      empty: tr(
        "No screens in this period. Your app records one each time it calls screen().",
        "Sin pantallas en este periodo. Tu app registra una cada vez que llama a screen().",
      ),
    },
  ];
  return (
    <div className={`cols${loading && data ? " loading" : ""}`}>
      {groups.map(({ report, title, note, rows, empty }) => {
        const columns = statColumns(
          (name) => `#/apps/${app.id}/events/${encodeURIComponent(name)}`,
          Math.max(0, ...(rows ?? []).map((r) => r.count)),
          report === "events",
        );
        return (
          <Section
            key={report}
            title={title}
            note={note}
            tools={
              rows && (
                <CsvButton
                  report={report}
                  title={title}
                  columns={columns}
                  rows={rows}
                  range={lastDays(days)}
                  disabled={loading}
                />
              )
            }
          >
            {!rows ? (
              <Loading rows={8} />
            ) : rows.length === 0 ? (
              <p className="empty">{empty}</p>
            ) : (
              <DataTable rows={rows} columns={columns} limit={10} />
            )}
          </Section>
        );
      })}
    </div>
  );
};
