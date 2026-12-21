import { tr } from "../locale.ts";
import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import type { EventDetail, EventStat } from "../api.ts";
import { BarList, ChartCard, DataTable, LineChart } from "../charts.tsx";
import { CsvButton } from "../CsvButton.tsx";
import { isoTime, lastDays, spanOf } from "../csv.ts";
import { reservedEvent } from "../definitions.tsx";
import { ago, compact, int } from "../format.ts";
import { go, useApi } from "../hooks.ts";

const Detail = ({ appId, name, days }: { appId: string; name: string; days: number }) => {
  const [prop, setProp] = useState("");
  const { data, error, loading } = useApi<EventDetail>(
    `/api/apps/${appId}/events/${encodeURIComponent(name)}?days=${days}${prop ? `&prop=${encodeURIComponent(prop)}` : ""}`,
  );
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="row">
        <button onClick={() => go(`/apps/${appId}/events`)}>{tr("← Events", "← Eventos")}</button>
        <h2>{name}</h2>
        {reservedEvent(name) && <span className="muted">{reservedEvent(name)}</span>}
      </div>
      {reservedEvent(name) && name !== "campaign_open" && (
        <p className="muted small">
          {tr(
            "Pulso filters properties on track events with this name even when autocapture is off. Screens are unaffected. Use a different event name for custom properties.",
            "Pulso filtra las propiedades de los eventos track con este nombre incluso si la captura automática está desactivada. No afecta a las pantallas. Usa otro nombre para tus propiedades personalizadas.",
          )}
        </p>
      )}
      <ChartCard
        title={tr("Occurrences", "Ocurrencias")}
        subtitle={tr("per day", "por día")}
        csv={{ report: `event-${name}`, range: spanOf(data.daily), disabled: loading }}
        table={{
          rows: data.daily,
          columns: [
            { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
            { key: "c", label: tr("Count", "Veces"), num: true, render: (r) => int(r.count), value: (r) => r.count },
            { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
          ],
        }}
      >
        <LineChart
          data={data.daily}
          series={[
            { key: "count", label: tr("Count", "Veces"), color: "var(--series-1)" },
            { key: "users", label: tr("Users", "Usuarios"), color: "var(--series-2)" },
          ]}
          format={(v) => int(v)}
        />
      </ChartCard>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Breakdown by property", "Desglose por propiedad")}</h2>
          <span className="spacer" />
          {prop && (
            <CsvButton
              report={`event-${name}-${prop}`}
              title={tr("Breakdown by property", "Desglose por propiedad")}
              rows={data.values}
              range={spanOf(data.daily)}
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
          <select value={prop} onChange={(e) => setProp(e.target.value)} aria-label={tr("Property", "Propiedad")}>
            <option value="">{tr("Select a property…", "Elige una propiedad…")}</option>
            {data.props.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        {data.props.length === 0 ? (
          <div className="empty">{tr("This event has no properties", "Este evento no tiene propiedades")}</div>
        ) : prop ? (
          <BarList
            rows={data.values}
            label={(r) => String(r.value)}
            value={(r) => r.count}
            format={compact}
            detail={(r) => `${int(r.count)}${tr(" occurrences · ", " veces · ")}${int(r.users)}${tr(" users", " usuarios")}`}
          />
        ) : (
          <div className="empty">{tr("Select a property to see its values", "Elige una propiedad para ver sus valores")}</div>
        )}
      </section>
    </div>
  );
};

export const EventsTab = ({ app, days, sub }: TabProps) => {
  const { data, error, loading } = useApi<{ track: EventStat[]; screen: EventStat[] }>(
    sub[0] ? null : `/api/apps/${app.id}/events?days=${days}`,
  );
  if (sub[0]) return <Detail appId={app.id} name={sub[0]} days={days} />;
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const columns = [
    {
      key: "n",
      label: tr("Name", "Nombre"),
      value: (r: EventStat) => r.name,
      render: (r: EventStat) => {
        const description = reservedEvent(r.name);
        return description ? (
          <>
            {r.name}
            <div className="muted small">{description}</div>
          </>
        ) : (
          r.name
        );
      },
    },
    {
      key: "c",
      label: tr("Count", "Veces"),
      num: true,
      render: (r: EventStat) => int(r.count),
      value: (r: EventStat) => r.count,
    },
    {
      key: "u",
      label: tr("Users", "Usuarios"),
      num: true,
      render: (r: EventStat) => int(r.users),
      value: (r: EventStat) => r.users,
    },
    {
      key: "l",
      label: tr("Last seen", "Último"),
      num: true,
      render: (r: EventStat) => ago(r.last_seen),
      value: (r: EventStat) => isoTime(r.last_seen),
    },
  ];
  const screenColumns = [
    { key: "n", label: tr("Name", "Nombre"), render: (r: EventStat) => r.name, value: (r: EventStat) => r.name },
    ...columns.slice(1),
  ];
  const range = lastDays(days);
  const open = (r: EventStat) => go(`/apps/${app.id}/events/${encodeURIComponent(r.name)}`);
  return (
    <div className={`grid cols-2${loading ? " loading" : ""}`}>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Events", "Eventos")}</h2>
          <span className="sub">track</span>
          <span className="spacer" />
          <CsvButton
            report="events"
            title={tr("Events", "Eventos")}
            columns={columns}
            rows={data.track}
            range={range}
            disabled={loading}
          />
        </div>
        <DataTable rows={data.track} columns={columns} onRowClick={open} />
      </section>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Screens", "Pantallas")}</h2>
          <span className="sub">screen</span>
          <span className="spacer" />
          <CsvButton
            report="screens"
            title={tr("Screens", "Pantallas")}
            columns={screenColumns}
            rows={data.screen}
            range={range}
            disabled={loading}
          />
        </div>
        <DataTable rows={data.screen} columns={screenColumns} onRowClick={open} />
      </section>
    </div>
  );
};
